// SPDX-License-Identifier: MIT
/**
 * Payment Provider Adapter Interface.
 * Keeps license fulfillment and compliance ledger generation decoupled from
 * any specific Merchant of Record (Creem, Paddle, Stripe).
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
  get providerName() {
    return 'paddle';
  }

  verifySignature() {
    throw new Error('PaddleAdapter is not enabled in this deployment.');
  }

  parseEvent() {
    throw new Error('PaddleAdapter is not enabled in this deployment.');
  }
}
