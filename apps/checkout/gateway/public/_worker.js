// Public address of the testnet checkout. It passes every request, unchanged, to the capipay-checkout Worker.
export default {
  fetch(request, env) {
    return env.CHECKOUT.fetch(request);
  },
};
