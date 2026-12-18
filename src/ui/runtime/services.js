import { client, configService } from "./hub.js";

export const getStoredValue = client.storage.get.bind(client.storage);
export const setStoredValue = client.storage.set.bind(client.storage);
export const watchStoredValue = client.storage.watch.bind(client.storage);
export const listenForConfigChange = client.onConfigChanged.bind(client);
export const { initializeConfigs } = configService;
