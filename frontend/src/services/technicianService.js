
import api from './api';

export const technicianService = {
  getMyDashboard: () =>
    api.get('/technicians/me/dashboard'),

  startJob: (repairOrderId) =>
    api.patch(`/technicians/me/jobs/${repairOrderId}/start`),

  completeJob: (repairOrderId) =>
    api.patch(`/technicians/me/jobs/${repairOrderId}/complete`),

  // Task #20: parts a technician can pick, and reporting one missing mid-job
  getPartsCatalogue: () =>
    api.get('/technicians/me/parts'),

  reportMissingPart: (repairOrderId, { part, quantity, note }) =>
    api.patch(`/technicians/me/jobs/${repairOrderId}/missing-part`, {
      part,
      quantity,
      note
    })
};
