declare module "govuk-frontend" {
  export interface InitAllOptions {
    scope?: Document | Element;
  }
  export function initAll(options?: InitAllOptions): void;
}
