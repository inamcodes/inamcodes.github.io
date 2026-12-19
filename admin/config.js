/*
 * Non-secret admin configuration.
 *
 * Leave apiBase empty when this dashboard is served by the Cloudflare Worker
 * (the recommended setup). The dashboard will call the Worker at the same origin.
 *
 * If you host admin/ on GitHub Pages instead, set apiBase to the Worker URL,
 * for example: "https://admin.example.com". Never put secrets in this file.
 */
window.PORTFOLIO_ADMIN_CONFIG = {
  apiBase: "https://inamcodes-portfolio-cms.inamcodes.workers.dev",
  publicSiteUrl: "https://inamcodes.github.io/"
};
