// Runs an Express handler without an HTTP request and returns
// { status, body }. Lets other features reuse a controller's logic
// (e.g. createRepairOrder from the ARC webhook and the demo button).
const callHandler = async (handler, req) => {
  const result = {};
  const res = {
    status(code) {
      result.status = code;
      return res;
    },
    json(body) {
      result.body = body;
      return res;
    },
  };
  await handler(req, res);
  return result;
};

module.exports = callHandler;
