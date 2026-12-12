import { getBusinessDateTimeParts } from "@/lib/time/business-time";

const POS_CONTINUATION_CUTOFF_MINUTES = 17 * 60 + 30;

export function canContinuePosShift(closedAt: Date, timezone: string) {
  const { hour, minute } = getBusinessDateTimeParts(closedAt, timezone);
  return hour * 60 + minute < POS_CONTINUATION_CUTOFF_MINUTES;
}
