/**
 * Data-analyst workbench UI, node half. Pure UI plugin: the empty apply lets
 * the Loader list the row; the browser half ships via exports["./client"],
 * discovered through the package.json dsh.client declaration.
 */

/** Host plugin body — no host-side behavior. */
export function apply(): void {}
