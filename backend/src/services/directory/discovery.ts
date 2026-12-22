import { enterpriseUrn, groupUrn, userUrn } from './store.js';

const schemaUrn = 'urn:ietf:params:scim:schemas:core:2.0:Schema';
interface Attribute {
  name: string;
  type: string;
  multiValued: boolean;
  required: boolean;
  mutability: string;
  subAttributes?: Attribute[];
}
const scalar = (name: string, type = 'string', required = false): Attribute => ({
  name,
  type,
  multiValued: false,
  required,
  mutability: 'readWrite',
});
const complex = (name: string, subAttributes: Attribute[], multiValued = false): Attribute => ({
  ...scalar(name, 'complex'),
  subAttributes,
  multiValued,
});
const contact = [scalar('type'), scalar('value'), scalar('primary', 'boolean')];
export const scimSchemas = [
  {
    id: userUrn,
    name: 'User',
    attributes: [
      scalar('externalId'),
      scalar('userName', 'string', true),
      scalar('displayName'),
      scalar('active', 'boolean'),
      complex(
        'name',
        ['formatted', 'givenName', 'familyName'].map((n) => scalar(n)),
      ),
      ...['title', 'userType', 'preferredLanguage', 'locale', 'timezone'].map((n) => scalar(n)),
      complex('emails', contact, true),
      complex('phoneNumbers', contact, true),
      complex(
        'addresses',
        ['type', 'streetAddress', 'postalCode', 'locality', 'region', 'country'].map((n) => scalar(n)),
        true,
      ),
    ],
  },
  {
    id: groupUrn,
    name: 'Group',
    attributes: [
      scalar('externalId'),
      scalar('displayName', 'string', true),
      complex('members', [scalar('value')], true),
    ],
  },
  {
    id: enterpriseUrn,
    name: 'EnterpriseUser',
    attributes: [
      ...['employeeNumber', 'costCenter', 'organization', 'division', 'department'].map((n) => scalar(n)),
      complex('manager', [scalar('value'), scalar('displayName')]),
    ],
  },
].map((s) => ({ ...s, schemas: [schemaUrn], meta: { resourceType: 'Schema' } }));
