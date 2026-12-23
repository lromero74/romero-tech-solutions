# RBAC and tenancy

## Role-Based Access Control (RBAC)

**Never hardcode role checks. Always use the permission system.**

```typescript
// ❌ WRONG
if (authUser.role === 'technician') { ... }

// ✅ CORRECT
const { checkPermission } = usePermission();
const canViewSoftDeleted = checkPermission('view.soft_deleted_businesses.enable');
{canViewSoftDeleted && <ShowSoftDeletedToggle />}
```

**Backend equivalent:**
```javascript
import { requirePermission } from '../middleware/permissionMiddleware.js';
router.post('/businesses', requirePermission('add.businesses.enable'), async (req, res) => { ... });
```

**Naming convention** for permission keys: `<verb>.<resource>.enable`
- `verb`: `view`, `add`, `modify`, `delete`, `manage`, `access`
- `resource`: snake_case noun describing the feature

**Granting permissions** to roles is done via SQL into `role_permissions`. The permission must exist in `permissions` first. Executive role gets all permissions implicitly via the `getUserPermissions()` shortcut, but `_checkPermissionInDatabase()` does NOT have that shortcut — every fine-grained backend check goes through the `role_permissions` table. So you still need to grant the permission to the executive role explicitly for the backend to allow it.

## Multi-Tenant Model

Confusingly named, but precise:

- **`employees` table**: staff. Not tied to a business. Access governed by their role's permissions.
- **`users` table**: clients. Each row has a `business_id`. Login via `/clogin`.
- **Businesses own**: `service_requests`, `service_locations`, `client_files`, `invoices`, scheduled-task contexts, `client_alert_subscriptions`, etc.

Any client-facing endpoint that returns or modifies business-owned data MUST filter by `req.user.business_id`. Any endpoint accepting a resource ID (for write/delete) MUST verify the resource belongs to the requester's business. (See `/whitebox` audit checklist.)
