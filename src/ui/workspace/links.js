import { Language } from "../../shared/hub.js";

const FAQ_LOCALES = new Set(
  Object.values(Language).filter((language) => language !== Language.System),
);

export function faqUrl(homepage, locale, section) {
  const url = new URL("/faq", homepage);
  url.hash = section;
  url.searchParams.set("lang", locale && FAQ_LOCALES.has(locale) ? locale : Language.English);
  return url.href;
}

export function createLaunchLink(hubUrl, groups) {
  const platforms = [...new Set(groups.flat())];
  if (!platforms.length || platforms.some((id) => !id.trim()))
    throw Error("No chat platforms selected");
  if (platforms.some((id) => id.includes(",")))
    throw Error("External launch links do not support commas in platform IDs");
  const url = new URL(hubUrl);
  url.search = "";
  url.hash = "";
  const params = new URLSearchParams({
    send: "1",
    platforms: platforms.join(","),
  });
  return `${url.href}?query={query}&${params}`;
}
