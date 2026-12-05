// pet-video-pipeline QA 预览静态服务(带 HTTP Range,视频可 seek 抽帧)。
// 用法: node tools/pet-video-pipeline/qa/serve.cjs  → 打开 http://localhost:8200
const http = require("http"), fs = require("fs"), path = require("path"), { execFile } = require("child_process");
const ROOT = path.resolve(__dirname, "../../..");          // 仓库根(可读 /assets 与 /tools)
const PORT = process.env.QA_PORT || 8200;
const MIME = { ".html":"text/html;charset=utf-8", ".js":"text/javascript", ".css":"text/css",
  ".json":"application/json", ".png":"image/png", ".jpg":"image/jpeg", ".jpeg":"image/jpeg",
  ".webm":"video/webm", ".mov":"video/quicktime", ".mp4":"video/mp4", ".svg":"image/svg+xml" };

http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split("?")[0]);
  if (p === "/" || p === "") {            // 重定向到完整路径,使页面里的相对路径(./manifest.json)正确解析
    res.writeHead(302, { Location: "/tools/pet-video-pipeline/qa/index.html" });
    return res.end();
  }
  // ── 生成端点：选模型 → gen-fullchain 全链路 → 返回六环节 stages（产物落在可静态回放的 _gen/）──
  if (p === "/api/gen-video" && req.method === "POST") {
    let b = ""; req.on("data", (c) => (b += c));
    req.on("end", () => {
      try {
        const { model, res: reso, dur, imageBase64 } = JSON.parse(b || "{}");
        const id = Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36);
        const outDir = path.join(__dirname, "_gen", id);
        fs.mkdirSync(outDir, { recursive: true });
        const args = ["tools/pet-video-pipeline/gen-fullchain.mjs", "--model", model, "--res", reso || "480p", "--dur", String(dur || 5), "--out", outDir];
        if (imageBase64) { const img = path.join(outDir, "_in.png"); fs.writeFileSync(img, Buffer.from(String(imageBase64).replace(/^data:[^,]+,/, ""), "base64")); args.push("--image", img); }
        console.log("gen-video:", model, reso, dur, "→", id);
        execFile("node", args, { cwd: ROOT, timeout: 360000, maxBuffer: 1e7 }, (err, stdout, stderr) => {
          res.writeHead(200, { "Content-Type": "application/json" });
          try {
            const j = JSON.parse(String(stdout).trim().split("\n").pop());
            const rel = (f) => `/tools/pet-video-pipeline/qa/_gen/${id}/${f}`;
            res.end(JSON.stringify({ ok: true, tokens: j.tokens, stages: {
              blue: rel("_blue.mp4"), keyed: rel("_keyed.mov"), defringed: rel("_defr.webm"),
              webm: rel("idle.webm"), mov: rel("idle.mov"), poster: rel("idle-poster.png"), scene: rel("idle-scene.mp4") } }));
          } catch (e) {
            res.end(JSON.stringify({ ok: false, error: String(stderr || (err && err.message) || e.message).slice(-700) }));
          }
        });
      } catch (e) { res.writeHead(500, { "Content-Type": "application/json" }); res.end(JSON.stringify({ ok: false, error: e.message })); }
    });
    return;
  }
  const fp = path.join(ROOT, p);
  if (!fp.startsWith(ROOT)) { res.writeHead(403); return res.end("403"); }
  fs.stat(fp, (e, st) => {
    if (e || !st.isFile()) { res.writeHead(404); return res.end("404 " + p); }
    const type = MIME[path.extname(fp).toLowerCase()] || "application/octet-stream";
    const range = req.headers.range;
    if (range) {
      const m = /bytes=(\d*)-(\d*)/.exec(range) || [];
      const s = parseInt(m[1] || "0", 10), end = m[2] ? parseInt(m[2], 10) : st.size - 1;
      if (s >= st.size) { res.writeHead(416, { "Content-Range": `bytes */${st.size}` }); return res.end(); }
      res.writeHead(206, { "Content-Type": type, "Content-Range": `bytes ${s}-${end}/${st.size}`,
        "Accept-Ranges": "bytes", "Content-Length": end - s + 1 });
      fs.createReadStream(fp, { start: s, end }).pipe(res);
    } else {
      res.writeHead(200, { "Content-Type": type, "Content-Length": st.size, "Accept-Ranges": "bytes" });
      fs.createReadStream(fp).pipe(res);
    }
  });
}).listen(PORT, () => console.log("QA preview on http://localhost:" + PORT));
