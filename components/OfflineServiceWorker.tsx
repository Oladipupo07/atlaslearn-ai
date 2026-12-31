"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

const CORE_ROUTES = [
  "/",
  "/dashboard",
  "/wallet",
  "/budget",
  "/roadmap",
  "/report",
  "/chatbot",
  "/quiz",
  "/scam-checker",
  "/profile",
  "/login",
  "/signup",
];

export function OfflineServiceWorker() {
  const router = useRouter();

  useEffect(() => {
    if (typeof window === "undefined" || !("serviceWorker" in navigator)) {
      return;
    }

    let isCancelled = false;
    let handleOnlineUpdate: (() => void) | null = null;

    const registerAndWarmCache = async () => {
      try {
        const registration = await navigator.serviceWorker.register("/sw.js", {
          scope: "/",
          updateViaCache: "none",
        });

        await navigator.serviceWorker.ready;
        if (isCancelled) return;

        // Pre-warm once per session when online to avoid redundant network traffic on every mount
        const alreadyWarmed = sessionStorage.getItem("atlaslearn_sw_warmed") === "1";
        if (navigator.onLine && !alreadyWarmed) {
          sessionStorage.setItem("atlaslearn_sw_warmed", "1");
          CORE_ROUTES.forEach((route) => {
            try {
              router.prefetch(route);
            } catch {}
          });

          const cache = await caches.open("atlaslearn-offline-v4");
          for (const route of CORE_ROUTES) {
            if (isCancelled) break;
            try {
              const res = await fetch(route, {
                credentials: "same-origin",
                headers: { Accept: "text/html" },
              });
              if (res && res.ok) {
                await cache.put(route, res.clone());
              }
            } catch {
              // Ignore network hiccups during background pre-warm
            }
          }
        }

        handleOnlineUpdate = () => {
          registration.update().catch(() => {});
        };
        window.addEventListener("online", handleOnlineUpdate);
      } catch (err) {
        console.warn("Service worker registration skipped:", err);
      }
    };

    registerAndWarmCache();

    return () => {
      isCancelled = true;
      if (handleOnlineUpdate) {
        window.removeEventListener("online", handleOnlineUpdate);
      }
    };
  }, [router]);

  return null;
}

