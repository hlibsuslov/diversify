import { Link } from "react-router";
import { FieldError } from "@/components/ui/field";
import { useT } from "@/lib/i18n";
import type { ApiError } from "@/lib/api";
import { deliveryLink } from "@/features/strategies/suggested-setting";

interface Props {
  message: string;
  about: ApiError["about"];
  /** The browser could not keep the edit as a draft, so the strategy opens in a tab of its own. */
  atRisk: boolean;
}

/** Why the basket was not saved. A refusal that comes from one strategy leads to it; the edit waits in its draft. */
export function SaveProblem({ message, about, atRisk }: Props) {
  const t = useT();
  const [strategy, ...others] = about?.strategies ?? [];
  const chain = about?.missingAddressOn;
  return (
    <FieldError role="alert">
      {message}
      {strategy && others.length === 0 && (
        <>
          {" "}
          <Link
            to={chain ? deliveryLink(strategy.id, chain) : `/strategies?edit=${encodeURIComponent(strategy.id)}`}
            {...(atRisk && { target: "_blank", rel: "noreferrer" })}
            className="font-medium underline underline-offset-4"
          >
            {chain ? t("baskets.dialog.addStrategyAddress") : t("baskets.dialog.openStrategy")}
          </Link>
        </>
      )}
    </FieldError>
  );
}
