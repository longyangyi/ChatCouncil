// 以天为单位记录设备活跃度并保留有限的同步历史。
import { STORAGE_KEYS, DEVICE_REGISTRY_KEY } from "./core.js";
import { createId } from "./environment.js";
export const ENTRY_SOURCE = `entry`;
export const INSTALL_SOURCE = `install`;
const DAY_MS = 86400000;
const DEVICE_RETENTION_DAYS = 180;
const MAX_DEVICES = 20;
const LEGACY_USAGE_KEYS = [
  STORAGE_KEYS.options,
  STORAGE_KEYS.lastWelcomeVersion,
  STORAGE_KEYS.lastWorkspaceWelcomeVersion,
  STORAGE_KEYS.firstUsedAt,
];
const dayNumber = (timestamp) => Math.floor(timestamp / DAY_MS);

function parseDeviceRegistry(value) {
  return !value || typeof value != `object` || Array.isArray(value)
    ? {}
    : Object.fromEntries(
        Object.entries(value).filter(
          ([id, day]) => /^[\w-]{1,64}$/.test(id) && Number.isSafeInteger(day) && day > 0,
        ),
      );
}

function pruneDevices(devices, today) {
  return Object.fromEntries(
    Object.entries(devices)
      .filter(([, day]) => today - day < DEVICE_RETENTION_DAYS)
      .sort(([, left], [, right]) => right - left)
      .slice(0, MAX_DEVICES),
  );
}

async function getOrCreateDeviceId(storage) {
  const stored = await storage.get(STORAGE_KEYS.presenceDeviceId);
  if (typeof stored == `string` && /^[\w-]{1,64}$/.test(stored)) return stored;
  const id = createId();
  await storage.set(STORAGE_KEYS.presenceDeviceId, id);
  return id;
}

export async function recordDeviceUsage({ local, sync, now = Date.now() }) {
  const today = dayNumber(now);
  if ((await local.get(STORAGE_KEYS.hubLastUsedDay)) !== today) {
    await local.set(STORAGE_KEYS.hubLastUsedDay, today);
  }
  const id = await getOrCreateDeviceId(local);
  try {
    const devices = parseDeviceRegistry(await sync.get(DEVICE_REGISTRY_KEY));
    if (devices[id] === today) return;
    await sync.set(
      DEVICE_REGISTRY_KEY,
      pruneDevices(
        {
          ...devices,
          [id]: today,
        },
        today,
      ),
    );
  } catch (error) {
    console.warn(`[Presence] Synced device registry unavailable:`, error);
  }
}

export async function getDeviceActivity({ local, sync, now = Date.now() }) {
  const today = dayNumber(now);
  const isActive = (day) => today - day < 7;
  const lastUsed = await local.get(STORAGE_KEYS.hubLastUsedDay);
  let localState;
  localState = Number.isSafeInteger(lastUsed)
    ? isActive(lastUsed)
      ? `active`
      : `inactive`
    : (await Promise.all(LEGACY_USAGE_KEYS.map((key) => local.get(key)))).some(
          (value) => value != null,
        )
      ? `inactive`
      : `never_opened`;
  let others;
  try {
    const id = await local.get(STORAGE_KEYS.presenceDeviceId);
    const days = Object.entries(parseDeviceRegistry(await sync.get(DEVICE_REGISTRY_KEY)))
      .filter(([key]) => key !== id)
      .map(([, day]) => day);
    others = days.length ? (days.some(isActive) ? `active` : `inactive`) : `none`;
  } catch {
    others = `unavailable`;
  }
  return {
    local: localState,
    others,
  };
}

export async function shouldReportInstallStatus(storage, now = Date.now()) {
  const previous = await storage.get(STORAGE_KEYS.installStatusAt);
  if (typeof previous != `number` || !Number.isFinite(previous) || previous > now) {
    await storage.set(STORAGE_KEYS.installStatusAt, now);
    return false;
  }
  if (now - previous < 604800000) {
    return false;
  }
  await storage.set(STORAGE_KEYS.installStatusAt, now);
  return true;
}
