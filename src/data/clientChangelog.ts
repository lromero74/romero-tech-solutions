/**
 * clientChangelog.ts - "What's new" list shown to CLIENTS (click the version label in the client portal).
 *
 * FOR A SMALL-BUSINESS OWNER, NOT ENGINEERS. Newest first. Only list things a client of the
 * portal would notice or care about. A release with nothing client-visible is simply left out
 * (no filler). No staff/admin items, no technical terms, no hostnames or secrets: this ships
 * in the public bundle. One short friendly line per item with a leading emoji, in English and
 * Spanish (usted). The staff list lives in changelog.ts.
 */
import type { ChangelogEntry } from './changelog';

export const clientChangelog: ChangelogEntry[] = [
  {
    version: '1.134.0',
    date: '2026-12-22',
    added: [
      {
        en: '🔧 If updates stop working on a device, its page now tells you a reboot is needed instead of showing an unclear status.',
        es: '🔧 Si las actualizaciones dejan de funcionar en un dispositivo, su página ahora le indica que es necesario reiniciarlo en lugar de mostrar un estado confuso.',
      },
    ],
    improved: [],
    fixed: [],
  },
  {
    version: '1.133.0',
    date: '2026-12-21',
    added: [
      {
        en: '📦 Device updates now show their progress right on the page, and each update shows its download size.',
        es: '📦 Las actualizaciones de los dispositivos ahora muestran su progreso en la página, y cada actualización muestra su tamaño de descarga.',
      },
    ],
    improved: [],
    fixed: [],
  },
  {
    version: '1.121.4',
    date: '2026-12-06',
    added: [
      {
        en: '🏷️ You can now see the app version at the top of the page, and tap it to read what is new.',
        es: '🏷️ Ahora puede ver la versión de la aplicación en la parte superior de la página y tocarla para leer las novedades.',
      },
    ],
    improved: [],
    fixed: [],
  },
  {
    version: '1.120.0',
    date: '2026-12-06',
    added: [],
    improved: [
      {
        en: '✉️ Alert emails and text messages are now cleaner and easier to read.',
        es: '✉️ Los correos y mensajes de texto de alertas ahora son más claros y fáciles de leer.',
      },
    ],
    fixed: [],
  },
  {
    version: '1.119.1',
    date: '2026-12-06',
    added: [],
    improved: [
      {
        en: '🌐 More of the portal now shows in Spanish or English, whichever you prefer.',
        es: '🌐 Más partes del portal ahora aparecen en español o inglés, según su preferencia.',
      },
    ],
    fixed: [],
  },
  {
    version: '1.118.1',
    date: '2026-12-06',
    added: [],
    improved: [],
    fixed: [
      {
        en: '🔐 Asking for a new sign-in code now sends it to the same place as the first one.',
        es: '🔐 Al pedir un nuevo código de acceso, ahora se envía al mismo lugar que el primero.',
      },
    ],
  },
  {
    version: '1.118.0',
    date: '2026-12-06',
    added: [
      {
        en: '💻 A new My devices page shows your devices and how healthy they are.',
        es: '💻 Una nueva página Mis dispositivos muestra sus dispositivos y qué tan saludables están.',
      },
      {
        en: '📬 If your provider turns it on, you can get a monthly health report for your devices by email.',
        es: '📬 Si su proveedor lo activa, puede recibir por correo un informe mensual sobre la salud de sus dispositivos.',
      },
    ],
    improved: [],
    fixed: [],
  },
  {
    version: '1.117.3',
    date: '2026-12-06',
    added: [],
    improved: [
      {
        en: '🔒 Your password and sign-in details are no longer kept in your browser, and sign-in codes are better protected.',
        es: '🔒 Su contraseña y sus datos de acceso ya no se guardan en el navegador, y los códigos de acceso están mejor protegidos.',
      },
    ],
    fixed: [],
  },
  {
    version: '1.117.2',
    date: '2026-12-06',
    added: [],
    improved: [
      {
        en: '🔒 Verifying your phone number and changing how you get sign-in codes are now better protected.',
        es: '🔒 La verificación de su número de teléfono y el cambio de cómo recibe los códigos de acceso ahora están mejor protegidos.',
      },
    ],
    fixed: [],
  },
  {
    version: '1.117.1',
    date: '2026-12-06',
    added: [],
    improved: [
      {
        en: '🔒 Devices you trusted are now forgotten when you change your password or turn two-step sign-in on or off.',
        es: '🔒 Los dispositivos de confianza se olvidan ahora cuando cambia su contraseña o activa o desactiva la verificación en dos pasos.',
      },
    ],
    fixed: [
      {
        en: '🔁 "Remember this device" now really remembers, and no longer forgets you after a browser update.',
        es: '🔁 «Recordar este dispositivo» ahora sí recuerda y ya no se le olvida después de actualizar el navegador.',
      },
    ],
  },
];
