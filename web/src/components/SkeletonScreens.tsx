import { SealLoader } from "./SealLoader";

export function PacksHomeSkeleton() {
  return (
    <div
      className="flex flex-col gap-5"
      aria-busy="true"
      aria-label="Loading booster pack machines"
      data-testid="packs-home-skeleton"
    >
      {/* Top Compact Booster Pack Selector Strip Skeleton */}
      <div className="flex items-stretch justify-start sm:justify-center gap-3 overflow-x-auto pb-1">
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            className="flex shrink-0 flex-col items-center w-[132px] rounded-2xl p-2.5 border border-white/[0.07] bg-[#11171D]/70"
          >
            <div className="sk-box sk-pack w-[52px]" />
            <div className="sk-box mt-2.5 h-3.5 w-16" />
            <div className="sk-box mt-1.5 h-3 w-11" />
            <div className="sk-box sk-pill mt-2 h-4 w-20" />
          </div>
        ))}
      </div>

      {/* Main 2-Column Hero Stage Skeleton */}
      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_360px] gap-6 items-start">
        {/* Left: Stage Room with 3-pack depth silhouette & animated SealLoader */}
        <section className="stage-room min-h-[460px] flex flex-col justify-between">
          <div className="flex items-center justify-between px-4 pt-4">
            <div className="flex items-center gap-2">
              <div className="sk-box sk-pill h-6 w-28" />
              <div className="sk-box sk-pill h-6 w-24" />
            </div>
            <div className="flex items-center gap-1.5">
              <div className="sk-box sk-pill h-8 w-8" />
              <div className="sk-box sk-pill h-8 w-8" />
              <div className="sk-box sk-pill h-8 w-8" />
            </div>
          </div>

          <div className="relative flex flex-1 items-center justify-center px-5 py-6">
            <div className="relative flex items-center justify-center">
              <div
                className="sk-box sk-pack w-[108px] opacity-40 -mr-7"
                style={{ transform: "scale(0.88) rotateY(14deg)" }}
              />
              <div className="relative z-10 flex items-center justify-center">
                <div className="sk-box sk-pack w-[140px] border-[#C7F284]/25 shadow-[0_24px_54px_-16px_rgba(0,0,0,0.8)]" />
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2">
                  <SealLoader size={58} label="Loading sealed pack pools" />
                </div>
              </div>
              <div
                className="sk-box sk-pack w-[108px] opacity-40 -ml-7"
                style={{ transform: "scale(0.88) rotateY(-14deg)" }}
              />
            </div>
          </div>

          <div className="flex items-center justify-between px-4 pb-3.5">
            <div className="sk-box h-3.5 w-48" />
            <div className="sk-box h-3.5 w-24" />
          </div>
        </section>

        {/* Right: PackControlSidebar Skeleton */}
        <aside className="rounded-2xl border border-white/[0.08] bg-[#11171D]/90 p-4 flex flex-col gap-3.5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex flex-col gap-1.5">
              <div className="sk-box h-5 w-36" />
              <div className="sk-box h-3 w-44" />
            </div>
            <div className="sk-box sk-pill h-6 w-16" />
          </div>

          <div className="rounded-xl border border-white/[0.06] bg-[#0B1015] p-3 flex flex-col gap-2">
            <div className="flex justify-between">
              <div className="sk-box h-3 w-24" />
              <div className="sk-box h-3 w-14" />
            </div>
            <div className="sk-box sk-pill h-2 w-full" />
            <div className="grid grid-cols-3 gap-2 pt-1">
              <div className="sk-box h-8 w-full" />
              <div className="sk-box h-8 w-full" />
              <div className="sk-box h-8 w-full" />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div className="sk-box h-10 w-full" />
            <div className="sk-box h-10 w-full" />
            <div className="sk-box h-10 w-full" />
          </div>

          <div className="sk-box h-10 w-full rounded-xl" />
          <div className="sk-box h-11 w-full rounded-xl" />
          <div className="sk-box h-16 w-full rounded-xl" />
        </aside>
      </div>

      {/* Below-the-Fold Card Showcase Skeleton */}
      <section className="rounded-2xl border border-white/[0.08] bg-[#11171D]/80 p-5 flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-col gap-1.5">
            <div className="sk-box h-5 w-48" />
            <div className="sk-box h-3.5 w-72 max-w-full" />
          </div>
          <div className="sk-box sk-pill h-8 w-32" />
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3.5">
          {[0, 1, 2, 3].map((idx) => (
            <div key={idx} className="sk-box sk-slab w-full" />
          ))}
        </div>
      </section>
    </div>
  );
}

export function GrailVaultSkeleton() {
  return (
    <div
      className="grid grid-cols-1 lg:grid-cols-[290px_minmax(0,1fr)] gap-5"
      aria-busy="true"
      aria-label="Loading Grail Vault"
      data-testid="grail-vault-skeleton"
    >
      <div className="panel flex flex-col items-center gap-3 p-5">
        <div className="sk-box sk-slab w-[210px]" />
        <div className="sk-box sk-pill h-5 w-32" />
      </div>

      <div className="panel flex flex-col gap-4 p-5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex flex-col gap-1.5">
            <div className="sk-box h-6 w-52" />
            <div className="sk-box h-3.5 w-64" />
          </div>
          <div className="sk-box sk-pill h-7 w-24" />
        </div>

        <div className="sk-box sk-pill h-3.5 w-full" />

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="sk-box h-16 w-full" />
          ))}
        </div>

        <div className="grid grid-cols-4 gap-2">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="sk-box h-9 w-full" />
          ))}
        </div>

        <div className="sk-box h-11 w-full" />
      </div>
    </div>
  );
}

export function CollectionGridSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading collector slabs" data-testid="collection-skeleton">
      <div className="collection-grid">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <div
            key={i}
            className="panel flex flex-col gap-2.5 p-2.5"
          >
            <div className="sk-box sk-slab w-full" />
            <div className="flex justify-between gap-2">
              <div className="sk-box h-3.5 w-14" />
              <div className="sk-box h-3.5 w-20" />
            </div>
            <div className="sk-box h-8 w-full" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function SetBinderSkeleton() {
  return (
    <div className="grid gap-4" aria-busy="true" aria-label="Loading Set Binder" data-testid="binder-skeleton">
      {[0, 1].map((colIdx) => (
        <div key={colIdx} className="panel grid gap-3.5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex flex-col gap-1.5">
              <div className="sk-box h-5 w-44" />
              <div className="sk-box h-3 w-56" />
            </div>
            <div className="sk-box sk-pill h-6 w-24" />
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-3">
            {[0, 1, 2, 3, 4].map((slotIdx) => (
              <div key={slotIdx} className="sk-box sk-slab w-full" />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export function ProgressionSkeleton() {
  return (
    <div className="grid gap-4" aria-busy="true" aria-label="Loading progression ledger" data-testid="progression-skeleton">
      <div className="panel grid gap-3">
        <div className="flex items-center justify-between gap-3">
          <div className="sk-box h-6 w-48" />
          <div className="sk-box sk-pill h-6 w-28" />
        </div>
        <div className="sk-box sk-pill h-3 w-full" />
        <div className="grid grid-cols-3 gap-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="sk-box h-14 w-full" />
          ))}
        </div>
      </div>
      <div className="panel grid gap-2.5">
        <div className="sk-box h-5 w-36" />
        {[0, 1, 2].map((i) => (
          <div key={i} className="sk-box h-16 w-full" />
        ))}
      </div>
    </div>
  );
}

export function LeaderboardRowsSkeleton() {
  return (
    <>
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <tr key={i} aria-hidden="true">
          <td>
            <div className="sk-box sk-pill h-4 w-8" />
          </td>
          <td>
            <div className="sk-box h-4 w-28" />
          </td>
          <td>
            <div className="sk-box h-4 w-20" />
          </td>
          <td>
            <div className="sk-box h-4 w-12" />
          </td>
          <td className="col-slabs">
            <div className="sk-box h-4 w-16" />
          </td>
          <td>
            <div className="sk-box h-4 w-12" />
          </td>
          <td className="is-right">
            <div className="sk-box ml-auto h-4 w-16" />
          </td>
        </tr>
      ))}
    </>
  );
}

export function ActivityFeedSkeleton() {
  return (
    <div className="ax-activity-list" aria-busy="true" aria-label="Loading activity feed" data-testid="activity-skeleton">
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <div key={i} className="ax-activity-row">
          <div className="ax-activity-main w-full">
            <div className="sk-box sk-pill h-4 w-4 shrink-0" />
            <div className="flex-1 flex flex-col gap-1.5 min-w-0">
              <div className="sk-box h-4 w-3/5 max-w-[340px]" />
              <div className="sk-box h-3 w-2/5 max-w-[220px]" />
            </div>
          </div>
          <div className="ax-activity-right shrink-0">
            <div className="sk-box h-4 w-16" />
            <div className="sk-box h-7 w-20" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function BattlesSkeleton() {
  return (
    <div className="grid gap-4" aria-busy="true" aria-label="Loading battles arena" data-testid="battles-skeleton">
      <div className="ax-panel grid gap-3">
        <div className="flex items-center justify-between gap-3">
          <div className="sk-box h-5 w-44" />
          <div className="sk-box h-4 w-36" />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="sk-box h-12 w-full" />
          ))}
        </div>
        <div className="flex gap-2.5">
          <div className="sk-box h-10 w-44" />
          <div className="sk-box h-10 w-44" />
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="ax-panel grid gap-3">
            <div className="flex justify-between">
              <div className="sk-box h-4 w-28" />
              <div className="sk-box sk-pill h-5 w-20" />
            </div>
            <div className="sk-box h-16 w-full" />
            <div className="sk-box h-9 w-full" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function CardDetailSkeleton() {
  return (
    <div
      className="grid grid-cols-1 sm:grid-cols-[210px_minmax(0,1fr)] gap-4 items-start"
      aria-busy="true"
      aria-label="Loading card provenance ledger"
      data-testid="card-detail-skeleton"
    >
      <div className="max-w-[210px] w-full mx-auto">
        <div className="sk-box sk-slab w-full" />
      </div>

      <div className="grid gap-3">
        <div className="flex gap-2">
          <div className="sk-box sk-pill h-5 w-24" />
          <div className="sk-box sk-pill h-5 w-28" />
        </div>
        <div className="sk-box h-6 w-48" />
        <div className="sk-box h-3.5 w-60" />

        <div className="panel p-2.5 grid grid-cols-3 gap-2">
          <div className="sk-box h-11 w-full" />
          <div className="sk-box h-11 w-full" />
          <div className="sk-box h-11 w-full" />
        </div>

        <div className="flex gap-2">
          <div className="sk-box h-8 w-32" />
          <div className="sk-box h-8 w-28" />
        </div>

        <div className="grid gap-2 pt-1">
          <div className="sk-box h-10 w-full" />
          <div className="sk-box h-10 w-full" />
        </div>
      </div>
    </div>
  );
}

export function ProofModalSkeleton() {
  return (
    <div className="grid gap-3 py-2" aria-busy="true" aria-label="Verifying commitment" data-testid="proof-modal-skeleton">
      <div className="sk-box h-12 w-full" />
      <div className="sk-box h-14 w-full" />
      <div className="sk-box h-14 w-full" />
      <div className="sk-box h-14 w-full" />
    </div>
  );
}
