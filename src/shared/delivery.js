// 平台页面载入状态及发送错误数据。
export const FRAME_KINDS = [`platform`, `foreign`, `error`, `unknown`];
export const FRAME_STATES = [
  `loading`,
  `load_failed`,
  `no_agent`,
  `agent_waiting`,
  `ready`,
  `unknown`,
];

export function getFrameState(state, timing) {
  if (state.ready && !state.waiting) {
    return `ready`;
  }
  if (state.error?.type === `loadFailed` || timing?.failedAt !== undefined) {
    return `load_failed`;
  }
  return timing
    ? timing.agentAt === undefined
      ? timing.loadedAt === undefined
        ? `loading`
        : `no_agent`
      : `agent_waiting`
    : `unknown`;
}

export function stripDeliveryDetails(result) {
  if (!result?.error || !(`delivery` in result.error)) return result;
  const { delivery, ...error } = result.error;
  return {
    ...result,
    error,
  };
}
