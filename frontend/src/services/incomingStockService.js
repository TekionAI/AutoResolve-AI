import api from './api';

export const incomingStockService = {
  // status: 'open' (default) | 'received' | 'all'
  getIncoming: (status = 'open') =>
    api.get('/incoming-stock', { params: { status } }),

  receive: (id, { receivedQuantity, damagedQuantity = 0, notes = '' }) =>
    api.put(`/incoming-stock/${id}/receive`, {
      receivedQuantity,
      damagedQuantity,
      notes
    }),

  // #21: the supplier changed the ETA. Send delayHours or expectedAt.
  updateEta: (id, { delayHours, expectedAt, reason = '' }) =>
    api.patch(`/incoming-stock/${id}/eta`, { delayHours, expectedAt, reason })
};
