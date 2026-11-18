import type { OpportunityMetadata } from "@/lib/opportunities";

const targetLabels = { form: "Application form", careers: "Application link", dm: "Direct message" } as const;

/** Evidence stays separate from the destinations a person can submit to. */
export function OpportunityDestinations({ opportunity }: { opportunity: OpportunityMetadata }) {
  const source = opportunity.version === 1 ? "X" : ({ linkedin: "LinkedIn", indeed: "Indeed", greenhouse: "Greenhouse", lever: "Lever", ashby: "Ashby", careers: "Company careers", "job-portal": "Job portal", x: "X" } as const)[opportunity.source];
  return (
    <div className="flex flex-col gap-3 text-sm">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="font-medium">{opportunity.version === 2 && opportunity.evidenceKind === "search-result" ? "Indexed source · partial evidence" : "Source evidence"}</span>
        <a href={opportunity.sourceUrl} target="_blank" rel="noopener noreferrer" className="break-all underline underline-offset-2 hover:text-primary-text">
          View on {source} <span aria-hidden="true">↗</span><span className="sr-only"> (opens in a new tab)</span>
        </a>
        {opportunity.author && <span className="text-muted">{opportunity.author}</span>}
      </div>
      <div className="flex flex-col gap-2">
        <span className="font-medium">Application destinations</span>
        {opportunity.targets.length ? (
          <ul className="flex flex-col gap-2">
            {opportunity.targets.map((target, index) => (
              <li key={`${target.kind}-${index}`}>
                {target.kind === "email" ? (
                  <a href={`mailto:${encodeURIComponent(target.address)}`} className="break-all underline underline-offset-2 hover:text-primary-text">Email · {target.address}</a>
                ) : (
                  <a href={target.url} target="_blank" rel="noopener noreferrer" className="break-all underline underline-offset-2 hover:text-primary-text">
                    {targetLabels[target.kind]} · {target.url}<span aria-hidden="true"> ↗</span><span className="sr-only"> (opens in a new tab)</span>
                  </a>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted">No separate application destination was included. Open the source to confirm how to apply.</p>
        )}
      </div>
    </div>
  );
}
