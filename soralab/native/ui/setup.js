const form = document.querySelector("#connect-form");
const input = document.querySelector("#server-url");
const error = document.querySelector("#error");
const savedButton = document.querySelector("#saved-server");
const key = "mirai.soralab.server";
const defaultServer = "https://soralab.hy-rain.net";

function normalizeServer(value) {
  const url = new URL(value.trim());
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("Use an http:// or https:// address.");
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("Remove any username, password, query string, or fragment from the address.");
  }
  url.pathname = url.pathname.replace(/\/$/, "") || "/";
  return url.toString().replace(/\/$/, "");
}

const saved = localStorage.getItem(key);
input.value = saved || defaultServer;
if (saved) {
  savedButton.hidden = false;
  savedButton.textContent = `Reconnect to ${saved}`;
  savedButton.addEventListener("click", () => form.requestSubmit());
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  error.hidden = true;
  let server;
  try {
    server = normalizeServer(input.value);
  } catch (cause) {
    error.textContent = cause instanceof TypeError ? "Enter a complete server address, such as https://tsunami.example.com." : cause.message;
    error.hidden = false;
    return;
  }
  if (new URL(server).protocol === "http:" &&
      !window.confirm("This connection uses unencrypted HTTP. Your traffic, including sign-in, may be visible on the network. Continue only if you trust this network and server.")) {
    return;
  }
  localStorage.setItem(key, server);
  window.location.assign(server);
});
