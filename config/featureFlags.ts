export interface FeatureFlags {
  enableDynamicCoupons: boolean;
}

export const featureFlags: FeatureFlags = {
  // Safe default: dynamic coupons stay disabled until they are explicitly enabled.
  enableDynamicCoupons: false
};
