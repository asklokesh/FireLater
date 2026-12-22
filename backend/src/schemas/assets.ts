import { z } from 'zod';

export const assetTypeEnum = z.enum(['hardware', 'software', 'network', 'cloud', 'virtual', 'other']);
export const assetCategoryEnum = z.enum([
  'server', 'workstation', 'laptop', 'mobile', 'printer', 'network_device',
  'storage', 'software_license', 'saas_subscription', 'virtual_machine',
  'container', 'database', 'application', 'other'
]);
export const assetStatusEnum = z.enum(['active', 'inactive', 'maintenance', 'retired', 'disposed', 'ordered', 'in_storage']);

export const listAssetsQuerySchema = z.object({
  page: z.coerce.number().int().positive().optional(),
  per_page: z.coerce.number().int().min(1).max(100).optional(),
  asset_type: assetTypeEnum.optional(),
  category: assetCategoryEnum.optional(),
  status: assetStatusEnum.optional(),
  search: z.string().max(200).optional(),
  q: z.string().max(200).optional(),
  owner_id: z.guid().optional(),
  assigned_to_id: z.guid().optional(),
  department: z.string().max(100).optional(),
});

export const assetIdSchema = z.object({
  id: z.guid(),
});


export type ListAssetsQueryInput = z.infer<typeof listAssetsQuerySchema>;
export type AssetIdInput = z.infer<typeof assetIdSchema>;
const text = z.string().max(200).optional();
const date = z.iso.date().optional();
export const createAssetSchema = z.object({
  name: z.string().trim().min(1).max(200), assetType: assetTypeEnum, category: assetCategoryEnum,
  description: z.string().max(10000).optional(), status: assetStatusEnum.optional(),
  location: text, department: z.string().max(100).optional(), ownerId: z.guid().optional(),
  assignedToId: z.guid().optional(), manufacturer: text, model: text, serialNumber: text, version: text,
  licenseType: text, licenseCount: z.number().int().nonnegative().optional(), licenseExpiry: date,
  purchaseDate: date, purchaseCost: z.number().nonnegative().optional(), warrantyExpiry: date,
  vendor: text, poNumber: text, ipAddress: z.union([z.ipv4(), z.ipv6()]).optional(),
  macAddress: z.string().regex(/^(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i).optional(), hostname: text,
  attributes: z.record(z.string(), z.unknown()).optional(),
}).strict();
export const updateAssetSchema = createAssetSchema.partial().extend({
  ownerId: z.guid().nullish(), assignedToId: z.guid().nullish(), licenseExpiry: date.nullable(),
  purchaseDate: date.nullable(), warrantyExpiry: date.nullable(), purchaseCost: z.number().nonnegative().nullish(),
});
export const assetIssueParams = z.object({ id: z.guid(), issueId: z.guid() });
export const assetRelationshipSchema = z.object({ childAssetId: z.guid(), relationshipType: z.string().min(1).max(50) });
export type CreateAssetInput = z.infer<typeof createAssetSchema>;
export type UpdateAssetInput = z.infer<typeof updateAssetSchema>;
