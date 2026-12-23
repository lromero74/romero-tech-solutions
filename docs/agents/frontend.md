# Frontend notes

## Translation Keys

Strings on the client dashboard are stored as translation keys in the database (`t_translations`, `t_translation_keys`, `t_languages`). When you add UI text on the `/clogin` flow, use a translation key — don't hardcode the English string.

If translation updates aren't showing, the user can clear their browser cache:
```javascript
// In browser console (F12)
localStorage.removeItem('translations_es')
localStorage.removeItem('translations_en')
location.reload()
```

## Form Validators (caveat)

Some form validators may be shared between the employee flow (`/employee`) and the client flow (`/clogin`) and their respective modals. **Always check before assuming a change to a validator only affects one flow** — you may break the other.

## Common Browser-State Resets (when debugging)

```javascript
// Full reset
localStorage.clear(); location.reload();

// Just auth keys
localStorage.removeItem('client_authUser');
localStorage.removeItem('client_sessionToken');
location.reload();
```
