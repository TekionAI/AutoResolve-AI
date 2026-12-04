const { approveTransfer, declineTransfer, listTransfers } = require("../services/transferService");

const fail = (res, error, fallback) => {
  if (!error.statusCode) console.error(`${fallback}:`, error.message);
  return res.status(error.statusCode || 500).json({
    success: false,
    message: error.statusCode ? error.message : fallback,
  });
};

// GET /api/transfers  (#51)
const getTransfers = async (req, res) => {
  try {
    return res.status(200).json({ success: true, data: await listTransfers(req.user) });
  } catch (error) {
    return fail(res, error, "Could not load transfer requests");
  }
};

// POST /api/transfers/:id/approve  (#51, Manager of the store giving the part)
const approve = async (req, res) => {
  try {
    const incoming = await approveTransfer({ incomingId: req.params.id, user: req.user });
    return res.status(200).json({
      success: true,
      message: `Approved: ${incoming.orderedQuantity} x ${incoming.part?.name || "part"} is on its way to the other store.`,
      data: { status: incoming.status, expectedAt: incoming.expectedAt },
    });
  } catch (error) {
    return fail(res, error, "Could not approve the transfer");
  }
};

// POST /api/transfers/:id/decline  (#51) - body: { reason }
const decline = async (req, res) => {
  try {
    const { incoming, plans, nextSources } = await declineTransfer({
      incomingId: req.params.id,
      user: req.user,
      reason: req.body?.reason,
    });
    return res.status(200).json({
      success: true,
      message: "Declined. The other store's AutoResolve agent is finding another source.",
      data: {
        status: incoming.transfer?.status,
        plansGenerated: plans.length,
        nextSources,
      },
    });
  } catch (error) {
    return fail(res, error, "Could not decline the transfer");
  }
};

module.exports = { getTransfers, approve, decline };
