import type { APIRoute } from 'astro';
import { neon } from '@neondatabase/serverless';
import { drizzle } from 'drizzle-orm/neon-http';
import { services, clients, contacts, notificationLogs } from '../../db/schema';
import { sql } from 'drizzle-orm';
import { getEnvVar } from '../../lib/env';
import { getRenewalEmailHtml, getServiceTypeLabel } from '../../lib/emailTemplates';

export const POST: APIRoute = async (context) => {
  const { request } = context;
  const secret = request.headers.get('X-Cron-Secret');
  const sessionSecret = getEnvVar(context, 'SESSION_SECRET');
  if (secret !== sessionSecret) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  try {
    const dbUrl = getEnvVar(context, 'DATABASE_URL');
    const sqlConnection = neon(dbUrl as string);
    const db = drizzle(sqlConnection);

    const now = new Date();

    const allServicesResult = await db.select({
      id: services.id,
      expiryDate: services.expiryDate,
      clientId: services.clientId,
      serviceType: services.serviceType,
      domain: services.domain,
      price: services.price,
      currency: services.currency,
      clientName: clients.companyName,
      contactEmail: contacts.email,
      contactName: contacts.name,
    }).from(services)
    .leftJoin(clients, sql`${services.clientId} = ${clients.id}`)
    .leftJoin(contacts, sql`${clients.contactId} = ${contacts.id}`);

    // Get all successfully sent notifications to avoid duplicate emails
    const sentLogs = await db.select().from(notificationLogs).where(sql`${notificationLogs.status} = 'sent'`);
    const sentNotifs = new Set(sentLogs.map(log => `${log.serviceId}-${log.type}`));

    const notifications: Array<{
      serviceId: string;
      type: string;
      toEmail: string;
      toName: string;
      serviceType: string;
      domain: string | null;
      price: string | null;
      currency: string | null;
      clientName: string;
      expiryDate: string;
      daysUntil: number;
    }> = [];

    for (const svc of allServicesResult) {
      if (!svc.expiryDate || !svc.contactEmail) continue;

      const daysUntil = Math.round(
        (new Date(svc.expiryDate).getTime() - now.getTime()) / 86400000
      );

      let notificationType: string | null = null;

      if (daysUntil <= 0) {
        notificationType = 'expired';
      } else if (daysUntil <= 7) {
        notificationType = '7d';
      } else if (daysUntil <= 15) {
        notificationType = '15d';
      } else if (daysUntil <= 30) {
        notificationType = '30d';
      }

      if (notificationType && !sentNotifs.has(`${svc.id}-${notificationType}`)) {
        notifications.push({
          serviceId: svc.id,
          type: notificationType,
          toEmail: svc.contactEmail,
          toName: svc.contactName || 'Cliente',
          serviceType: svc.serviceType,
          domain: svc.domain,
          price: svc.price,
          currency: svc.currency,
          clientName: svc.clientName || 'Cliente',
          expiryDate: svc.expiryDate,
          daysUntil,
        });
      }
    }

    const sentResults: Array<{ email: string; type: string; success: boolean }> = [];

    for (const notif of notifications) {
      const emailHtml = getRenewalEmailHtml({
        toName: notif.toName,
        serviceType: notif.serviceType,
        domain: notif.domain,
        expiryDate: notif.expiryDate,
        daysUntil: notif.daysUntil,
        price: notif.price,
        currency: notif.currency,
      });

      try {
        let success = false;
        const resendApiKey = getEnvVar(context, 'RESEND_API_KEY');
        const emailFrom = getEnvVar(context, 'EMAIL_FROM') || 'Mauricio Correa <notificaciones@updates.maurouix.com>';
        const emailBcc = getEnvVar(context, 'EMAIL_BCC') ?? 'maocorrea.d@gmail.com';
        if (resendApiKey) {
          const resendResponse = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: {
              'Authorization': `Bearer ${resendApiKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              from: emailFrom,
              to: notif.toEmail,
              ...(emailBcc && { bcc: emailBcc }),
              subject: `Renovación de ${notif.domain || getServiceTypeLabel(notif.serviceType)} en ${notif.daysUntil} días`,
              html: emailHtml,
            }),
          });
          success = resendResponse.ok;
        } else {
          console.log(`[DEMO] Would send email to ${notif.toEmail}: ${notif.type}`);
          success = true;
        }

        await db.insert(notificationLogs).values({
          serviceId: notif.serviceId,
          type: notif.type,
          status: success ? 'sent' : 'failed',
        });

        sentResults.push({ email: notif.toEmail, type: notif.type, success });
      } catch (emailError) {
        console.error(`Failed to send email to ${notif.toEmail}:`, emailError);
        sentResults.push({ email: notif.toEmail, type: notif.type, success: false });
      }
    }

    return new Response(JSON.stringify({
      processed: notifications.length,
      results: sentResults,
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  } catch (error) {
    console.error('Notification processing error:', error);
    return new Response(JSON.stringify({ error: 'Internal server error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    });
  }
};
