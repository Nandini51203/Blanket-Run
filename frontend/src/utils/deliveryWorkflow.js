/**
 * Shared client-side workflow state predicates synchronized with backend
 * confirmPickup / confirmDelivery state transitions.
 */

export function canVolunteerConfirmPickup(record) {
  if (!record) return false;
  if (record.deliveryFound === false || !record.deliveryId) return false;
  return record.status === 'Claimed' && record.handoverConfirmed === true;
}

export function canConfirmHandover(record, userRole) {
  if (!record) return false;
  if (!['collection_point', 'admin'].includes(userRole)) return false;
  return record.status === 'Claimed' && record.handoverConfirmed !== true;
}

export function getVolunteerClaimStageLabel(claim) {
  if (!claim) return '';
  if (claim.status === 'Cancelled') return 'Cancelled';
  if (claim.status === 'Claimed') {
    if (claim.deliveryFound === false || !claim.deliveryId) {
      return 'Delivery Record Unavailable';
    }
    return claim.handoverConfirmed === true
      ? 'Handover Confirmed — Ready for Pickup'
      : 'Awaiting Collection Point Handover';
  }
  if (claim.status === 'Picked up') {
    return 'Picked Up — Awaiting Delivery';
  }
  if (claim.status === 'Delivered') {
    return claim.shelterVerified
      ? 'Delivered — Receipt Verified'
      : 'Delivered — Awaiting Shelter Receipt';
  }
  return claim.status || '';
}

export function getDeliveryNextStep(delivery, userRole) {
  if (!delivery) return { action: null, label: '—' };

  if (canConfirmHandover(delivery, userRole)) {
    return { action: 'handover', label: 'Confirm Handover' };
  }

  if (userRole === 'volunteer' && delivery.status === 'Claimed') {
    if (delivery.handoverConfirmed === true) {
      return { action: 'pickup', label: 'Confirm Pickup' };
    }
    return { action: null, label: 'Awaiting Collection Point Handover' };
  }

  if (['collection_point', 'admin'].includes(userRole) && delivery.status === 'Claimed' && delivery.handoverConfirmed === true) {
    return { action: null, label: 'Ready for Volunteer Pickup' };
  }

  if (userRole === 'volunteer' && delivery.status === 'Picked up') {
    return { action: 'deliver', label: 'Confirm Delivery' };
  }

  if (delivery.status === 'Picked up') {
    return { action: null, label: 'Picked Up — Awaiting Delivery' };
  }

  if (['shelter', 'admin'].includes(userRole) && delivery.status === 'Delivered' && !delivery.shelterVerified) {
    return { action: 'verify', label: 'Verify Receipt' };
  }

  if (delivery.status === 'Delivered') {
    return {
      action: null,
      label: delivery.shelterVerified ? 'Verified Delivered' : 'Awaiting Shelter Receipt'
    };
  }

  return { action: null, label: '—' };
}
