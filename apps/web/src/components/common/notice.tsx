import type { ComponentProps, ComponentType, ReactNode, SVGProps } from "react";
import { AlertDescription, AlertTitle, InlineAlert } from "@/components/ui/alert";

export function Notice({
  tone = "info",
  icon: Icon,
  figure,
  title,
  detail,
  actions,
  ...props
}: Omit<ComponentProps<"div">, "title"> & {
  tone?: "info" | "warning" | "danger" | "success";
  icon?: ComponentType<SVGProps<SVGSVGElement>>;
  figure?: ReactNode;
  title: ReactNode;
  detail?: ReactNode;
  actions?: ReactNode;
  contentRole?: ComponentProps<"div">["role"];
}) {
  return (
    <InlineAlert variant={tone} data-slot="notice" data-tone={tone} icon={Icon && <Icon />} figure={figure} actions={actions} {...props}>
      <AlertTitle>{title}</AlertTitle>
      {detail && <AlertDescription>{detail}</AlertDescription>}
    </InlineAlert>
  );
}
