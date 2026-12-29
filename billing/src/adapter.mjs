/**
 * Pluggable Merchant-of-Record (MoR) payment adapter contract.
 * Start with CreemAdapter (Mainland China individual -> Alipay), then drop in
 * PaddleAdapter (HK Limited -> Airwallex/SWIFT) with zero license-engine changes.
 */
export class PaymentAdapter {
  get providerName() {
    throw new Error('Not implemented');
  }

  verifySignature(_rawBody, _headers) {
    throw new Error('Not implemented');
  }

  parseEvent(_rawBody) {
    throw new Error('Not implemented');
  }
}

export class PaddleAdapterStub extends PaymentAdapter {
  constructor({ webhookSecret }) {
    super();
    this.webhookSecret = webhookSecret;
  }

  get providerName() {
    return 'paddle';
  }

  verifySignature() {
    throw new Error('PaddleAdapter activates once you upgrade to HK Limited + Paddle MoR.');
  }
}
