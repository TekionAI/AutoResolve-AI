// #53: customer live status page.
const { getPublicStatus, getStatusLink } = require("../services/customerStatusService");
const { sendClientError } = require("../utils/clientError");

// GET /api/public/status/:token   (no login: the token is the key)
const getCustomerStatus = async (req, res) => {
  try {
    const status = await getPublicStatus(req.params.token);

    // Never cache: the page polls for changes, and shared caches must not keep it.
    res.set("Cache-Control", "no-store");

    if (!status) {
      return res.status(404).json({
        success: false,
        message: "This status link is not valid or has expired. Please contact the service centre.",
      });
    }

    return res.status(200).json({ success: true, data: status });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// POST /api/repair-orders/:id/status-link   body: { regenerate?: true }
// Staff get (or create) the link to share with the customer. regenerate
// makes a new link and stops the old one working.
const createStatusLink = async (req, res) => {
  try {
    const link = await getStatusLink({
      repairOrderId: req.params.id,
      dealershipId: req.user.dealership,
      regenerate: req.body?.regenerate === true,
    });

    return res.status(200).json({ success: true, data: link });
  } catch (error) {
    return sendClientError(req, res, error, 500);
  }
};

module.exports = { getCustomerStatus, createStatusLink };
