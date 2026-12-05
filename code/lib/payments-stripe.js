// lib/payments-stripe.js — 海外市场支付位（Stripe）。
// 【仅海外】由 feature/h5-overseas 伙伴实现；中国线只留接口，调用即抛 501，不影响微信/支付宝。
import { marketNotImplemented } from './market.js';

export function isStripeConfigured() {
  return false; // 伙伴接入后改为读 STRIPE_SECRET_KEY 等
}

export async function createStripeCheckout(/* order, req */) {
  throw marketNotImplemented('payment:stripe-checkout');
}

export async function handleStripeWebhook(/* req, rawBody */) {
  throw marketNotImplemented('payment:stripe-webhook');
}
