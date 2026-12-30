// Public address of the merchant app. It passes every request, unchanged, to the capipay-merchant Worker.
export default {
  fetch(request, env) {
    return env.MERCHANT.fetch(request);
  },
};
