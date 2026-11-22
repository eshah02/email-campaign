// One vocabulary for "will this campaign send?", derived only from persisted
// facts: the campaign's saved schedule and its latest dispatch job. A saved
// schedule alone never sends; only an armed job (CampaignSendJob) does.
export type DeliveryState =
  | 'NOT_SCHEDULED'
  | 'SCHEDULE_SAVED_NOT_ARMED'
  | 'SCHEDULE_OVERDUE_NOT_ARMED'
  | 'ARMED_WAITING'
  | 'SENDING'
  | 'PAUSED'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED';

export const deliveryLabels: Record<DeliveryState, string> = {
  NOT_SCHEDULED: 'Not scheduled',
  SCHEDULE_SAVED_NOT_ARMED: 'Schedule saved · not armed',
  SCHEDULE_OVERDUE_NOT_ARMED: 'Schedule passed · not armed · nothing sent',
  ARMED_WAITING: 'Armed · waiting for due time',
  SENDING: 'Sending',
  PAUSED: 'Paused',
  COMPLETED: 'Completed',
  FAILED: 'Failed',
  CANCELLED: 'Cancelled',
};

type When = Date | string | null | undefined;
const at = (value: When) => (value ? new Date(value).getTime() : NaN);

export function deliveryState(
  input: {
    status: string;
    scheduledAt: When;
    job?: { state: string; dueAt: When } | null;
    // Completed-job outcome, when the caller has recipient counts.
    outcome?: { total: number; accepted: number; captured: number; uncertain: number };
  },
  now = Date.now(),
): { state: DeliveryState; label: string } {
  const result = (state: DeliveryState) => ({ state, label: deliveryLabels[state] });
  const job = input.job;
  if (job && job.state === 'PAUSED') return result('PAUSED');
  if (job && job.state === 'PREPARING' && at(job.dueAt) > now) return result('ARMED_WAITING');
  if (job && ['PREPARING', 'QUEUED', 'RUNNING'].includes(job.state)) return result('SENDING');
  // A finished job armed for exactly the saved time is that schedule's outcome.
  const ranSchedule = !!job && at(job.dueAt) === at(input.scheduledAt);
  if (input.status === 'SCHEDULED' && input.scheduledAt && !ranSchedule) {
    return result(at(input.scheduledAt) > now ? 'SCHEDULE_SAVED_NOT_ARMED' : 'SCHEDULE_OVERDUE_NOT_ARMED');
  }
  if (job?.state === 'CANCELLED') return result('CANCELLED');
  if (job?.state === 'COMPLETED') {
    const o = input.outcome;
    return result(o && o.total > 0 && !o.accepted && !o.captured && !o.uncertain ? 'FAILED' : 'COMPLETED');
  }
  return result('NOT_SCHEDULED');
}
