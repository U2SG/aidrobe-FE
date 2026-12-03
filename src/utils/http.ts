// Pull the HTTP status off an axios-style error without scattering the cast
// across screens. Returns undefined for non-HTTP errors.
export function httpStatus(err: unknown): number | undefined {
  return (err as { response?: { status?: number } })?.response?.status;
}

export function httpReason(err: unknown): string | undefined {
  const reason = (err as { response?: { data?: { data?: { reason?: unknown } } } })?.response?.data?.data?.reason;
  return typeof reason === 'string' ? reason : undefined;
}
