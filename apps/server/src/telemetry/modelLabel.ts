import {
  CURRENT_MODEL_SLUGS_BY_PROVIDER,
  LEGACY_MODEL_SLUGS_BY_PROVIDER,
  type ProviderKind,
} from "@piedpiper/contracts";
import { normalizeModelSlug } from "@piedpiper/shared/model";

/**
 * The model name analytics reports. A built-in slug or one of its aliases maps to the slug. Any
 * other id is user-defined and can name a person, a deployment or a local file, so it reports only
 * the provider as `custom:<provider>`. No model reports nothing.
 */
export function analyticsModelLabel(
  provider: ProviderKind,
  model: string | null | undefined,
): string | undefined {
  const slug = normalizeModelSlug(model, provider);
  if (slug === null) return undefined;
  return CURRENT_MODEL_SLUGS_BY_PROVIDER[provider].includes(slug) ||
    LEGACY_MODEL_SLUGS_BY_PROVIDER[provider].includes(slug)
    ? slug
    : `custom:${provider}`;
}
