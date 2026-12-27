/**
 * A search that did not return products.
 * blocked: Instamart refused us, so the run must stop instead of trying again.
 */
export class ScraperError extends Error {
  constructor(code, message, { blocked = false, cause } = {}) {
    super(message, cause ? { cause } : undefined);
    Object.assign(this, { name: "ScraperError", code, blocked });
  }
}

export const loginRequired = () =>
  new ScraperError("LOGIN_REQUIRED", "Instamart asks for a login before searching. Run `npm run login` first.", { blocked: true });
