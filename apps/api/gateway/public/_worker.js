// Public address of the testnet API. It passes every request, unchanged, to the capipay-api Worker.
export default {
  fetch(request, env) {
    return env.API.fetch(request);
  },
};
