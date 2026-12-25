"use client";
import { Fragment } from "react";
import { useEdgeText } from "@/components/postflop/edge";
import type { Key } from "@/lib/i18n/ja";
import type { PfFlop } from "@/lib/postflop/decode";
import { pastStreets } from "@/lib/postflop/replay";
import { useSettings } from "@/lib/settings";

/**
 * What was done on the streets that are over at `nodeId` ("フロップ BTN ベット 32% → コール"): their moves leave the table
 * when the next card comes, and the answer depends on them. From the start as tall as it is at the end of the line
 * (`end`), so the table under it keeps its size while the others act.
 */
export function LineSoFar({ flop, nodeId, end, seats }: { flop: PfFlop; nodeId: number; end: number; seats: [string, string] }) {
  const { t } = useSettings();
  const edgeText = useEdgeText();
  const line = (id: number) =>
    pastStreets(flop, id).map(({ street, moves }, i) => (
      <Fragment key={street}>
        {i > 0 && " "}
        <span>
          {t(`pf.street.${street}` as Key)}{" "}
          <b className="font-semibold text-ink">
            {moves.length ? moves.map((m) => (m.label.key === "call" ? edgeText(m.label) : `${seats[m.actor]} ${edgeText(m.label)}`)).join(" → ") : t("pf.bothCheck")}
          </b>
        </span>
      </Fragment>
    ));
  return (
    <div className="grid min-h-4 text-xs text-muted *:flex *:flex-wrap *:justify-center *:gap-x-3 *:text-center *:[grid-area:1/1]">
      <p className="invisible" aria-hidden>
        {line(end)}
      </p>
      <p data-testid="line-so-far">{line(nodeId)}</p>
    </div>
  );
}
