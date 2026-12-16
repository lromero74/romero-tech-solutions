import twilio from 'twilio';
import translationService from './translationService.js';

class TwilioSmsService {
  constructor() {
    this.client = twilio(
      process.env.TWILIO_ACCOUNT_SID,
      process.env.TWILIO_AUTH_TOKEN
    );
    this.fromNumber = process.env.TWILIO_PHONE_NUMBER;

    console.log('🔧 TwilioSmsService initialized');
    console.log(`📱 From Number: ${this.fromNumber}`);
  }

  async sendSMS(to, message, options = {}) {
    try {
      // Destination and body stay out of logs; SID/status below are enough
      // to trace delivery (pass-2 sweep, Medium).
      console.log(`📱 Sending SMS via Twilio`);

      const result = await this.client.messages.create({
        body: message,
        from: this.fromNumber,
        to: to,
        ...options
      });

      console.log(`✅ Twilio SMS sent successfully. SID: ${result.sid}`);
      console.log(`📊 Status: ${result.status}`);

      return {
        success: true,
        messageId: result.sid,
        status: result.status,
        provider: 'twilio'
      };
    } catch (error) {
      console.error('❌ Twilio SMS error:', error);
      throw new Error(`Twilio SMS failed: ${error.message}`);
    }
  }

  async sendMfaCode(phoneNumber, firstName, mfaCode, userLanguage = 'en') {
    try {
      // Never log the recipient, code, or message body: log aggregators
      // would become a replay store for live MFA codes (pass-2 sweep).
      console.log(`🚀 TwilioSmsService.sendMfaCode called (language: ${userLanguage})`);

      // Get translated message from database (reuse existing translation system)
      const message = await translationService.getTranslation(
        'sms.mfa.message',
        userLanguage,
        { firstName, code: mfaCode }
      );

      return await this.sendSMS(phoneNumber, message);
    } catch (error) {
      console.error('❌ Error sending MFA SMS via Twilio:', error);
      throw error;
    }
  }

  // Test method to verify Twilio connection
  async testConnection() {
    try {
      console.log('🧪 Testing Twilio connection...');

      // Validate account by fetching account info
      const account = await this.client.api.accounts(process.env.TWILIO_ACCOUNT_SID).fetch();

      console.log(`✅ Twilio connection successful`);
      console.log(`📋 Account: ${account.friendlyName}`);
      console.log(`💰 Status: ${account.status}`);

      return {
        success: true,
        account: {
          sid: account.sid,
          friendlyName: account.friendlyName,
          status: account.status
        }
      };
    } catch (error) {
      console.error('❌ Twilio connection test failed:', error);
      throw new Error(`Twilio connection failed: ${error.message}`);
    }
  }
}

export default new TwilioSmsService();