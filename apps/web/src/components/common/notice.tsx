import type { ComponentProps, ComponentType, ReactNode, SVGProps } from "react";
import { AlertDescription, AlertTitle, InlineAlert } from "@/components/ui/alert";

export function Notice({
  tone = "info",
  icon: Icon,
  title,
  detail,
  actions,
  ...props
}: Omit<ComponentProps<"div">, "title"> & {
  tone?: "info" | "warning" | "danger" | "success";
  icon?: ComponentType<SVGProps<SVGSVGElement>>;
  title: ReactNode;
  detail?: ReactNode;
  actions?: ReactNode;
  contentRole?: ComponentProps<"div">["role"];
}) {
  return (
    <InlineAlert variant={tone} data-slot="notice" data-tone={tone} icon={Icon && <Icon />} actions={actions} {...props}>
      <AlertTitle>{title}</AlertTitle>
      {detail && <AlertDescription>{detail}</AlertDescription>}
    </InlineAlert>
  );
}
