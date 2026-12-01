"use strict";
import { showToast } from "./notifications.js";

const data = document.getElementById("precache-payload").textContent;
const precacheList = data.split(" ");
if ("serviceWorker" in navigator) {
  window.addEventListener("load", async () => {
    try {
      const registration = await navigator.serviceWorker.register("/sw.js", {
        scope: "/",
        type: "module",
      });

      if (registration.installing) {
        showToast("Installing Service Worker", "warning");
      } else if (registration.waiting) {
        showToast("Service Worker waiting", "info");
      }

      const readyReg = await navigator.serviceWorker.ready;
      if (readyReg.active) {
        readyReg.active.postMessage({
          type: "PRECACHE",
          payload: precacheList,
        });
      }
    } catch (error) {
      showToast("Service Worker registration failed", "error");
      console.error(error);
    }
  });
}

const broadcast = new BroadcastChannel("hzsw-channel");
broadcast.onmessage = (event) => {
  if (event.data && event.data.type === "SW_PRECACHE") {
    showToast("Pre-cache started", "warning");
  } else if (event.data && event.data.type === "SW_PRECACHE_FINISH") {
    showToast("Pre-cache completed ", "success");
  } else if (event.data && event.data.type === "SW_PRECACHE_ERR") {
    showToast("Pre-cache error", "error");
  } else if (event.data && event.data.type === "SW_ACTIVATED") {
    showToast("Service Worker activated", "info");
  } else if (event.data && event.data.type === "SW_INSTALL_FINISH") {
    showToast("Service Worker deployed", "success");
  } else if (event.data && event.data.type === "SW_INSTALL_ERR") {
    showToast("Service Worker installation failed", "error");
  }
};
