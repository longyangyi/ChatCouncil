const icons = new Map(
  Object.entries({
    Gemini: "/assets/platforms/Gemini.png",
    DeepSeek: "/assets/platforms/DeepSeek.svg",
    ChatGLM: "/assets/platforms/ChatGLM.png",
    ChatGPT: "/assets/platforms/ChatGPT.svg",
    HunYuan: "/assets/platforms/HunYuan.png",
  }),
);
export const getPlatformLogo = (id) => icons.get(id);
export const requiresLightBackground = (id) => id === "ChatGPT";
export function platformInitial(name) {
  const initial = [...name.trim()][0] ?? "";
  return /[a-z]/i.test(initial) ? initial.toUpperCase() : initial;
}
