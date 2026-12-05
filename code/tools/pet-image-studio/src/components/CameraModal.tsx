import React, { useRef, useState, useEffect } from 'react';
import { Camera, X, RefreshCw, CheckCircle2 } from 'lucide-react';

interface CameraModalProps {
  onCapture: (base64Img: string) => void;
  onClose: () => void;
  title: string;
}

export default function CameraModal({ onCapture, onClose, title }: CameraModalProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [capturedImage, setCapturedImage] = useState<string | null>(null);

  useEffect(() => {
    async function startCamera() {
      try {
        const mediaStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment', width: 640, height: 640 },
          audio: false
        });
        setStream(mediaStream);
        if (videoRef.current) {
          videoRef.current.srcObject = mediaStream;
        }
      } catch (err: any) {
        console.error("Camera access failed:", err);
        setError("无法访问摄像头。请检查浏览器权限设置，或直接通过‘上传本地照片’功能。");
      }
    }
    startCamera();

    return () => {
      if (stream) {
        stream.getTracks().forEach(track => track.stop());
      }
    };
  }, []);

  const takePhoto = () => {
    if (videoRef.current && canvasRef.current) {
      const video = videoRef.current;
      const canvas = canvasRef.current;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        // Draw square crop from center
        const size = Math.min(video.videoWidth, video.videoHeight);
        const startX = (video.videoWidth - size) / 2;
        const startY = (video.videoHeight - size) / 2;

        canvas.width = 512;
        canvas.height = 512;
        ctx.drawImage(video, startX, startY, size, size, 0, 0, 512, 512);

        const dataUrl = canvas.toDataURL('image/png');
        setCapturedImage(dataUrl);
      }
    }
  };

  const confirmPhoto = () => {
    if (capturedImage) {
      onCapture(capturedImage);
      onClose();
    }
  };

  return (
    <div id="camera-modal-backdrop" className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-md">
      <div id="camera-modal-content" className="relative w-full max-w-md overflow-hidden bg-slate-900 border border-slate-700 rounded-3xl shadow-2xl">
        <div className="flex items-center justify-between p-5 border-b border-slate-800">
          <h3 className="text-lg font-medium text-white flex items-center gap-2">
            <Camera className="w-5 h-5 text-indigo-400" />
            <span>{title}</span>
          </h3>
          <button 
            id="close-camera-btn"
            onClick={onClose} 
            className="p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 rounded-full transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 flex flex-col items-center">
          {error ? (
            <div className="text-center py-8 px-4 text-red-400">
              <p className="text-sm font-medium mb-3">{error}</p>
              <button 
                id="close-camera-error-btn"
                onClick={onClose}
                className="px-4 py-2 bg-slate-800 hover:bg-slate-750 text-white rounded-xl text-xs transition-colors"
              >
                关闭并使用本地上传
              </button>
            </div>
          ) : !capturedImage ? (
            <div className="relative w-full aspect-square bg-black border border-slate-800 rounded-2xl overflow-hidden shadow-inner">
              <video 
                ref={videoRef} 
                autoPlay 
                playsInline 
                className="w-full h-full object-cover scale-x-[-1]" 
              />
              <div className="absolute inset-0 border-2 border-indigo-500/30 rounded-2xl pointer-events-none flex items-center justify-center">
                <div className="w-48 h-48 border border-dashed border-white/40 rounded-full" />
              </div>
            </div>
          ) : (
            <div className="relative w-full aspect-square bg-slate-950 border border-slate-800 rounded-2xl overflow-hidden shadow-lg">
              <img 
                src={capturedImage} 
                alt="Captured" 
                className="w-full h-full object-cover" 
                referrerPolicy="no-referrer"
              />
              <div className="absolute top-3 right-3 bg-indigo-500 text-white px-2.5 py-1 text-xs rounded-full flex items-center gap-1 shadow">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>拍摄成功</span>
              </div>
            </div>
          )}

          <canvas ref={canvasRef} className="hidden" />

          <div className="mt-6 flex gap-4 w-full justify-center">
            {!capturedImage ? (
              <button
                id="capture-photo-btn"
                onClick={takePhoto}
                disabled={!!error}
                className="px-6 py-3 bg-gradient-to-r from-indigo-500 to-purple-500 hover:from-indigo-600 hover:to-purple-600 disabled:opacity-50 text-white font-medium rounded-full flex items-center gap-2 shadow-lg transition-all"
              >
                <Camera className="w-4 h-4" />
                <span>按下快门</span>
              </button>
            ) : (
              <>
                <button
                  id="retake-photo-btn"
                  onClick={() => setCapturedImage(null)}
                  className="px-5 py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-300 font-medium rounded-xl flex items-center gap-2 text-sm transition-all"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>重拍</span>
                </button>
                <button
                  id="confirm-photo-btn"
                  onClick={confirmPhoto}
                  className="px-6 py-2.5 bg-indigo-500 hover:bg-indigo-600 text-white font-medium rounded-xl flex items-center gap-2 text-sm shadow-md transition-all"
                >
                  <span>确认使用</span>
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
