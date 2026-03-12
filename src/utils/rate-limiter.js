class RateLimiter {
  constructor(maxRequests, windowMs) {
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
    this.tokens = maxRequests;
    this.lastRefill = Date.now();
  }

  refill() {
    const elapsed = Date.now() - this.lastRefill;
    if (elapsed >= this.windowMs) {
      this.tokens = this.maxRequests;
      this.lastRefill = Date.now();
    }
  }

  async acquire() {
    this.refill();
    if (this.tokens <= 0) {
      const waitTime = this.windowMs - (Date.now() - this.lastRefill);
      await new Promise(resolve => setTimeout(resolve, Math.max(waitTime, 50)));
      this.refill();
    }
    this.tokens--;
  }
}

module.exports = { RateLimiter };
