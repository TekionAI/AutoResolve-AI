// #129 / #130 / #133: recall campaigns, scoped to the caller's dealership.
const recallService = require("../services/recallService");
const { sendClientError } = require("../utils/clientError");

const answer = (fn, status = 200) => async (req, res) => {
  try {
    const data = await fn(req);
    return res.status(status).json({ success: true, data });
  } catch (error) {
    if ([400, 404, 409].includes(error.statusCode)) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    return sendClientError(req, res, error, 500);
  }
};

// GET /api/recalls
const listRecalls = answer((req) => recallService.listCampaigns(req.user.dealership));

// POST /api/recalls   (Manager) body: { recallId, title, labourMinutes, make?, models?, vinRanges?, parts? }
const createRecall = answer((req) => recallService.createCampaign(req.user.dealership, req.body), 201);

// POST /api/recalls/:id/scan   #129 find affected vehicles, #133 tell ARC
const scanRecall = answer((req) => recallService.scanCampaign(req.params.id, req.user.dealership));

// GET /api/recalls/:id/vehicles   vehicles found by the last scan
const getRecallVehicles = answer((req) => recallService.getAffected(req.params.id, req.user.dealership));

// GET /api/recalls/:id/parts-plan   #130 where the parts would come from
const getRecallPartsPlan = answer((req) => recallService.planParts(req.params.id, req.user.dealership));

// POST /api/recalls/:id/order-parts   (Manager) #130 places that plan
const orderRecallParts = answer((req) => recallService.orderParts(req.params.id, req.user.dealership, req.user), 201);

module.exports = {
  listRecalls,
  createRecall,
  scanRecall,
  getRecallVehicles,
  getRecallPartsPlan,
  orderRecallParts,
};
