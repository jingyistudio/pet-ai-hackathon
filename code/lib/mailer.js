const PURPOSE_SUBJECT = {
  verify: 'Verify your Moodmold account',
  reset: 'Reset your Moodmold password',
};

const PURPOSE_BODY = {
  verify: (code) => `Your Moodmold verification code is: ${code}\n\nThis code expires in 10 minutes.`,
  reset: (code) => `Your Moodmold password reset code is: ${code}\n\nThis code expires in 10 minutes.`,
};

export function hasMailConfig() {
  return Boolean(process.env.RESEND_API_KEY && process.env.MAIL_FROM);
}

export async function sendVerificationEmail(email, code, purpose) {
  const subject = PURPOSE_SUBJECT[purpose] || 'Your Moodmold code';
  const text = (PURPOSE_BODY[purpose] || ((c) => `Your code: ${c}`))(code);

  if (!hasMailConfig()) {
    if (process.env.NODE_ENV === 'production' || process.env.VERCEL_ENV === 'production') {
      const err = new Error('Email service not configured');
      err.status = 503;
      throw err;
    }
    console.info(`[mailer dev] ${purpose} code for ${email}: ${code}`);
    return { dev: true, code };
  }

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: process.env.MAIL_FROM,
      to: [email],
      subject,
      text,
    }),
  });

  if (!res.ok) {
    const body = await res.text();
    const err = new Error(`Email send failed: ${body || res.statusText}`);
    err.status = 502;
    throw err;
  }

  return { dev: false };
}
