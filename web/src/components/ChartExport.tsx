"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useSettings } from "@/lib/settings";
import { chartPng } from "@/lib/study/chartImage";
import type { ChartModel } from "@/lib/study/chartImage";
import { shareFile } from "@/lib/util/share";
import { haptic } from "@/lib/util/haptics";

const BTN = "inline-flex min-h-tap shrink-0 items-center gap-1.5 rounded-full border border-line bg-surface px-3.5 text-sm font-bold text-muted disabled:opacity-60";

/**
 * "Save as image" and "Print" for the preflop chart of Study (docs/17 G20). Both make the same PNG
 * (lib/study/chartImage.ts): saving shares it on a touch screen that can share files, else downloads it; printing puts
 * it on its own in a print-only element (globals.css `.print-chart`) and opens the print dialog. Until the chart is
 * there (`ready`) neither can be tapped.
 */
export function ChartExport({ model, ready, fileName }: { model: () => ChartModel | null; ready: boolean; fileName: string }) {
  const { t } = useSettings();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [printUrl, setPrintUrl] = useState<string | null>(null);
  const urls = useRef<string[]>([]);

  useEffect(
    () => () => {
      for (const u of urls.current) URL.revokeObjectURL(u);
      delete document.documentElement.dataset.print;
    },
    [],
  );

  const make = async (): Promise<Blob | null> => {
    const m = model();
    if (!m) return null;
    setBusy(true);
    setFailed(false);
    try {
      return await chartPng(m);
    } catch {
      setFailed(true);
      return null;
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    haptic.tap();
    const blob = await make();
    if (!blob) return;
    const file = new File([blob], fileName, { type: "image/png" });
    const touch = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
    const out = await shareFile(file, model()?.title ?? "", navigator, touch);
    if (out !== "download") return;
    const url = URL.createObjectURL(blob);
    urls.current.push(url);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    document.body.append(a);
    a.click();
    a.remove();
  };

  const print = async () => {
    haptic.tap();
    const blob = await make();
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    urls.current.push(url);
    setPrintUrl(url);
  };

  // once the picture is in the print-only element: print it, then take it away
  const printed = () => {
    const done = () => {
      delete document.documentElement.dataset.print;
      setPrintUrl(null);
    };
    document.documentElement.dataset.print = "chart";
    window.addEventListener("afterprint", done, { once: true });
    window.print();
  };

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button type="button" data-testid="chart-image" disabled={busy || !ready} onClick={() => void save()} className={BTN}>
        <span aria-hidden>⤓</span>
        {t("chart.image")}
      </button>
      <button type="button" data-testid="chart-print" disabled={busy || !ready} onClick={() => void print()} className={BTN}>
        <span aria-hidden>⎙</span>
        {t("chart.print")}
      </button>
      <span role="status" className="text-xs text-muted">
        {failed ? t("chart.failed") : ""}
      </span>
      {printUrl &&
        createPortal(
          <div className="print-chart" data-testid="print-chart">
            {/* eslint-disable-next-line @next/next/no-img-element -- a local object URL made on this device, printed as is */}
            <img src={printUrl} alt={model()?.title ?? ""} onLoad={printed} />
          </div>,
          document.body,
        )}
    </span>
  );
}
