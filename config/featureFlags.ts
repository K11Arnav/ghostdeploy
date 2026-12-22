export interface FeatureFlags {
  enableDynamicCoupons: boolean;
}

export const featureFlags: FeatureFlags = {
  // UNSAFE: dynamic coupons are enabled by default on this branch.
  enableDynamicCoupons: true
};
