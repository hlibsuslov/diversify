/** The mascot looking around while the app loads: the same picture index.html starts with, so the change is not seen. */
export function BrandLoader() {
  return (
    <picture>
      <source media="(prefers-reduced-motion: no-preference)" srcSet="/mascot/loading.webp" />
      <img src="/mascot/rest.webp" alt="" width={136} height={136} draggable={false} className="mx-auto size-32 select-none" />
    </picture>
  );
}
