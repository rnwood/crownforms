import { FormRenderer } from "./form/FormRenderer";
import { ServerFormRenderer } from "./server/ServerFormRenderer";
import type { FormRendererProps } from "./form/types";
import type { ServerFormRendererProps } from "./server/ServerFormRenderer";

/** Convenience alias for the optional non-GDS/white-label library renderer. */
export function WhiteLabelFormRenderer(props: Omit<FormRendererProps, "rendererStyle">) {
  return <FormRenderer {...props} rendererStyle="white-label" />;
}

/** Convenience alias for the optional non-GDS/white-label authoritative server renderer. */
export function WhiteLabelServerFormRenderer(props: Omit<ServerFormRendererProps, "rendererStyle">) {
  return <ServerFormRenderer {...props} rendererStyle="white-label" />;
}
