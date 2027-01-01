export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.5"
  }
  public: {
    Tables: {
      ad_networks: {
        Row: {
          credentials: Json
          enabled: boolean
          network: string
          updated_at: string
        }
        Insert: {
          credentials?: Json
          enabled?: boolean
          network: string
          updated_at?: string
        }
        Update: {
          credentials?: Json
          enabled?: boolean
          network?: string
          updated_at?: string
        }
        Relationships: []
      }
      admin_pins: {
        Row: {
          created_at: string
          pin_hash: string
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          pin_hash: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          pin_hash?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      ai_prompts: {
        Row: {
          active: boolean
          char_count: number
          content: string
          created_at: string
          id: string
          kind: string
          updated_at: string
          version_label: string
        }
        Insert: {
          active?: boolean
          char_count?: number
          content: string
          created_at?: string
          id?: string
          kind?: string
          updated_at?: string
          version_label: string
        }
        Update: {
          active?: boolean
          char_count?: number
          content?: string
          created_at?: string
          id?: string
          kind?: string
          updated_at?: string
          version_label?: string
        }
        Relationships: []
      }
      ai_provider_config: {
        Row: {
          api_key: string | null
          created_at: string
          provider: string
          updated_at: string
        }
        Insert: {
          api_key?: string | null
          created_at?: string
          provider: string
          updated_at?: string
        }
        Update: {
          api_key?: string | null
          created_at?: string
          provider?: string
          updated_at?: string
        }
        Relationships: []
      }
      app_events: {
        Row: {
          created_at: string
          event: string
          id: string
          meta: Json
          user_id: string
        }
        Insert: {
          created_at?: string
          event: string
          id?: string
          meta?: Json
          user_id: string
        }
        Update: {
          created_at?: string
          event?: string
          id?: string
          meta?: Json
          user_id?: string
        }
        Relationships: []
      }
      creator_payouts: {
        Row: {
          admin_note: string | null
          amount_ngn: number
          created_at: string
          id: string
          paid_at: string | null
          payout_details: string
          requested_at: string
          status: string
          user_id: string
        }
        Insert: {
          admin_note?: string | null
          amount_ngn: number
          created_at?: string
          id?: string
          paid_at?: string | null
          payout_details: string
          requested_at?: string
          status?: string
          user_id: string
        }
        Update: {
          admin_note?: string | null
          amount_ngn?: number
          created_at?: string
          id?: string
          paid_at?: string | null
          payout_details?: string
          requested_at?: string
          status?: string
          user_id?: string
        }
        Relationships: []
      }
      community_outcome_reminders: {
        Row: {
          cancelled_reason: string | null
          created_at: string
          cycle_number: number
          dismissed: boolean
          id: string
          last_error: string | null
          next_retry_at: string | null
          notified_at: string | null
          pair: string
          processing_at: string | null
          push_sent_at: string | null
          remind_at: string
          reminder_stage: string
          retry_count: number
          status: string
          timeframe: string | null
          trade_id: string
          trade_type: string
          updated_at: string
          user_id: string
        }
        Insert: {
          cancelled_reason?: string | null
          created_at?: string
          cycle_number?: number
          dismissed?: boolean
          id?: string
          last_error?: string | null
          next_retry_at?: string | null
          notified_at?: string | null
          pair: string
          processing_at?: string | null
          push_sent_at?: string | null
          remind_at: string
          reminder_stage?: string
          retry_count?: number
          status?: string
          timeframe?: string | null
          trade_id: string
          trade_type?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          cancelled_reason?: string | null
          created_at?: string
          cycle_number?: number
          dismissed?: boolean
          id?: string
          last_error?: string | null
          next_retry_at?: string | null
          notified_at?: string | null
          pair?: string
          processing_at?: string | null
          push_sent_at?: string | null
          remind_at?: string
          reminder_stage?: string
          retry_count?: number
          status?: string
          timeframe?: string | null
          trade_id?: string
          trade_type?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "community_outcome_reminders_trade_id_fkey"
            columns: ["trade_id"]
            isOneToOne: false
            referencedRelation: "trades"
            referencedColumns: ["id"]
          },
        ]
      }
      credit_transactions: {
        Row: {
          amount: number
          created_at: string
          credit_source_type: string | null
          description: string | null
          id: string
          reference: string | null
          scan_job_id: string | null
          type: string
          user_id: string
        }
        Insert: {
          amount: number
          created_at?: string
          credit_source_type?: string | null
          description?: string | null
          id?: string
          reference?: string | null
          scan_job_id?: string | null
          type: string
          user_id: string
        }
        Update: {
          amount?: number
          created_at?: string
          credit_source_type?: string | null
          description?: string | null
          id?: string
          reference?: string | null
          scan_job_id?: string | null
          type?: string
          user_id?: string
        }
        Relationships: []
      }
      daily_scan_usage: {
        Row: {
          ad_unlocks: number
          day: string
          scans_used: number
          updated_at: string
          user_id: string
        }
        Insert: {
          ad_unlocks?: number
          day?: string
          scans_used?: number
          updated_at?: string
          user_id: string
        }
        Update: {
          ad_unlocks?: number
          day?: string
          scans_used?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      daily_unlock_usage: {
        Row: {
          ad_unlocks: number
          day: string
          updated_at: string
          user_id: string
        }
        Insert: {
          ad_unlocks?: number
          day: string
          updated_at?: string
          user_id: string
        }
        Update: {
          ad_unlocks?: number
          day?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      device_bonus_claims: {
        Row: {
          amount: number
          created_at: string
          fingerprint: string
          id: string
          ip_hash: string | null
          user_id: string
        }
        Insert: {
          amount?: number
          created_at?: string
          fingerprint: string
          id?: string
          ip_hash?: string | null
          user_id: string
        }
        Update: {
          amount?: number
          created_at?: string
          fingerprint?: string
          id?: string
          ip_hash?: string | null
          user_id?: string
        }
        Relationships: []
      }
      engagement_push_log: {
        Row: {
          created_at: string
          day: string
          id: string
          kind: string
          user_id: string
        }
        Insert: {
          created_at?: string
          day?: string
          id?: string
          kind: string
          user_id: string
        }
        Update: {
          created_at?: string
          day?: string
          id?: string
          kind?: string
          user_id?: string
        }
        Relationships: []
      }
      follows: {
        Row: {
          created_at: string
          follower_id: string
          following_id: string
        }
        Insert: {
          created_at?: string
          follower_id: string
          following_id: string
        }
        Update: {
          created_at?: string
          follower_id?: string
          following_id?: string
        }
        Relationships: []
      }
      monetization_settings: {
        Row: {
          daily_ad_unlocks: number
          daily_free_scans: number
          gate_enabled: boolean
          id: boolean
          min_stop_btcusd: number
          min_stop_xauusd: number
          updated_at: string
        }
        Insert: {
          daily_ad_unlocks?: number
          daily_free_scans?: number
          gate_enabled?: boolean
          id?: boolean
          min_stop_btcusd?: number
          min_stop_xauusd?: number
          updated_at?: string
        }
        Update: {
          daily_ad_unlocks?: number
          daily_free_scans?: number
          gate_enabled?: boolean
          id?: boolean
          min_stop_btcusd?: number
          min_stop_xauusd?: number
          updated_at?: string
        }
        Relationships: []
      }
      notifications: {
        Row: {
          actor_id: string | null
          body: string
          community_reminder_id: string | null
          created_at: string
          id: string
          read_at: string | null
          scan_alert_id: string | null
          subscription_notification_id: string | null
          title: string
          trade_id: string | null
          type: string
          url: string
          user_id: string
        }
        Insert: {
          actor_id?: string | null
          body: string
          community_reminder_id?: string | null
          created_at?: string
          id?: string
          read_at?: string | null
          scan_alert_id?: string | null
          subscription_notification_id?: string | null
          title: string
          trade_id?: string | null
          type: string
          url?: string
          user_id: string
        }
        Update: {
          actor_id?: string | null
          body?: string
          community_reminder_id?: string | null
          created_at?: string
          id?: string
          read_at?: string | null
          scan_alert_id?: string | null
          subscription_notification_id?: string | null
          title?: string
          trade_id?: string | null
          type?: string
          url?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "notifications_community_reminder_id_fkey"
            columns: ["community_reminder_id"]
            isOneToOne: false
            referencedRelation: "community_outcome_reminders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "notifications_scan_alert_id_fkey"
            columns: ["scan_alert_id"]
            isOneToOne: false
            referencedRelation: "scan_alerts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "notifications_subscription_notification_id_fkey"
            columns: ["subscription_notification_id"]
            isOneToOne: false
            referencedRelation: "subscription_notifications"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "notifications_trade_id_fkey"
            columns: ["trade_id"]
            isOneToOne: false
            referencedRelation: "trades"
            referencedColumns: ["id"]
          },
        ]
      }
      onboarding_scan_events: {
        Row: {
          created_at: string
          id: string
          step: number
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          step: number
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          step?: number
          user_id?: string
        }
        Relationships: []
      }
      payment_intents: {
        Row: {
          amount: number
          attempt_count: number
          checkout_url: string | null
          confirmed_at: string | null
          created_at: string
          credits: number | null
          currency: string
          expires_at: string
          id: string
          kind: string
          last_checked_at: string | null
          last_error: string | null
          next_retry_at: string | null
          plan_id: string | null
          provider: string
          provider_status: string | null
          reference: string
          status: string
          updated_at: string
          user_id: string
        }
        Insert: {
          amount: number
          attempt_count?: number
          checkout_url?: string | null
          confirmed_at?: string | null
          created_at?: string
          credits?: number | null
          currency?: string
          expires_at?: string
          id?: string
          kind: string
          last_checked_at?: string | null
          last_error?: string | null
          next_retry_at?: string | null
          plan_id?: string | null
          provider?: string
          provider_status?: string | null
          reference: string
          status?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          amount?: number
          attempt_count?: number
          checkout_url?: string | null
          confirmed_at?: string | null
          created_at?: string
          credits?: number | null
          currency?: string
          expires_at?: string
          id?: string
          kind?: string
          last_checked_at?: string | null
          last_error?: string | null
          next_retry_at?: string | null
          plan_id?: string | null
          provider?: string
          provider_status?: string | null
          reference?: string
          status?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      payment_provider_config: {
        Row: {
          created_at: string
          live: boolean
          provider: string
          public_key: string | null
          public_key_live: string | null
          public_key_test: string | null
          secret_key: string | null
          secret_key_live: string | null
          secret_key_test: string | null
          updated_at: string
          webhook_url: string | null
        }
        Insert: {
          created_at?: string
          live?: boolean
          provider: string
          public_key?: string | null
          public_key_live?: string | null
          public_key_test?: string | null
          secret_key?: string | null
          secret_key_live?: string | null
          secret_key_test?: string | null
          updated_at?: string
          webhook_url?: string | null
        }
        Update: {
          created_at?: string
          live?: boolean
          provider?: string
          public_key?: string | null
          public_key_live?: string | null
          public_key_test?: string | null
          secret_key?: string | null
          secret_key_live?: string | null
          secret_key_test?: string | null
          updated_at?: string
          webhook_url?: string | null
        }
        Relationships: []
      }
      platform_settings: {
        Row: {
          creator_revenue_share_pct: number
          id: boolean
          instagram_url: string | null
          resolution_deadline_hours: number
          support_telegram_url: string | null
          support_whatsapp_url: string | null
          telegram_url: string | null
          tiktok_url: string | null
          updated_at: string
          usd_enabled: boolean
          usdt_enabled: boolean
          whatsapp_url: string | null
          x_url: string | null
          youtube_url: string | null
        }
        Insert: {
          creator_revenue_share_pct?: number
          id?: boolean
          instagram_url?: string | null
          resolution_deadline_hours?: number
          support_telegram_url?: string | null
          support_whatsapp_url?: string | null
          telegram_url?: string | null
          tiktok_url?: string | null
          updated_at?: string
          usd_enabled?: boolean
          usdt_enabled?: boolean
          whatsapp_url?: string | null
          x_url?: string | null
          youtube_url?: string | null
        }
        Update: {
          creator_revenue_share_pct?: number
          id?: boolean
          instagram_url?: string | null
          resolution_deadline_hours?: number
          support_telegram_url?: string | null
          support_whatsapp_url?: string | null
          telegram_url?: string | null
          tiktok_url?: string | null
          updated_at?: string
          usd_enabled?: boolean
          usdt_enabled?: boolean
          whatsapp_url?: string | null
          x_url?: string | null
          youtube_url?: string | null
        }
        Relationships: []
      }
      profiles: {
        Row: {
          account_currency: string
          account_hedging_mode: string
          account_leverage: number | null
          account_size: number | null
          account_type: string
          allowed_instruments: string[] | null
          auto_post_enabled: boolean
          auto_scan_reminders: boolean
          avatar_url: string | null
          cash_ngn: number
          community_outcome_reminders: boolean
          consistency_rule_cap_pct: number | null
          created_at: string
          creator_access_granted: boolean
          creator_earnings_ngn: number
          credits: number
          current_balance: number | null
          display_name: string | null
          followers_count: number
          following_count: number
          free_scans_expires_at: string | null
          free_scans_remaining: number
          handle: string
          has_seen_demo_scan: boolean
          id: string
          instrument_type: string
          last_daily_free_on: string | null
          lot_sizing_mode: string
          max_daily_drawdown_pct: number | null
          max_drawdown: number
          max_overall_drawdown_pct: number | null
          min_trading_days: number | null
          no_time_limit: boolean
          onboarding_ad_scans_allowed: number
          onboarding_ad_scans_used: number
          onboarding_free_scans_granted: number
          onboarding_free_scans_used: number
          payout_approved: boolean
          phase_time_limit_days: number | null
          profit_target_unit: string
          profit_target_value: number | null
          prop_firm_name: string | null
          prop_firm_stage: string | null
          purchased_credits: number
          referral_count: number
          referral_credits: number
          referral_credits_earned: number
          referred_by: string | null
          risk_per_trade_pct: number | null
          risk_profile: string
          roi: number
          settled_trades: number
          signup_bonus_claimed: boolean
          subscription_credits: number
          subscription_daily_credits: number
          subscription_entitlement_id: string | null
          subscription_expires_at: string | null
          subscription_last_refill_on: string | null
          subscription_next_refill_at: string | null
          subscription_notifications: boolean
          subscription_plan: string | null
          timezone: string | null
          unresolved_trades: number
          wallet_usd: number
          win_rate: number
          win_streak: number
        }
        Insert: {
          account_currency?: string
          account_hedging_mode?: string
          account_leverage?: number | null
          account_size?: number | null
          account_type?: string
          allowed_instruments?: string[] | null
          auto_post_enabled?: boolean
          auto_scan_reminders?: boolean
          avatar_url?: string | null
          cash_ngn?: number
          community_outcome_reminders?: boolean
          consistency_rule_cap_pct?: number | null
          created_at?: string
          creator_access_granted?: boolean
          creator_earnings_ngn?: number
          credits?: number
          current_balance?: number | null
          display_name?: string | null
          followers_count?: number
          following_count?: number
          free_scans_expires_at?: string | null
          free_scans_remaining?: number
          handle: string
          has_seen_demo_scan?: boolean
          id: string
          instrument_type?: string
          last_daily_free_on?: string | null
          lot_sizing_mode?: string
          max_daily_drawdown_pct?: number | null
          max_drawdown?: number
          max_overall_drawdown_pct?: number | null
          min_trading_days?: number | null
          no_time_limit?: boolean
          onboarding_ad_scans_allowed?: number
          onboarding_ad_scans_used?: number
          onboarding_free_scans_granted?: number
          onboarding_free_scans_used?: number
          payout_approved?: boolean
          phase_time_limit_days?: number | null
          profit_target_unit?: string
          profit_target_value?: number | null
          prop_firm_name?: string | null
          prop_firm_stage?: string | null
          purchased_credits?: number
          referral_count?: number
          referral_credits?: number
          referral_credits_earned?: number
          referred_by?: string | null
          risk_per_trade_pct?: number | null
          risk_profile?: string
          roi?: number
          settled_trades?: number
          signup_bonus_claimed?: boolean
          subscription_credits?: number
          subscription_daily_credits?: number
          subscription_entitlement_id?: string | null
          subscription_expires_at?: string | null
          subscription_last_refill_on?: string | null
          subscription_next_refill_at?: string | null
          subscription_notifications?: boolean
          subscription_plan?: string | null
          timezone?: string | null
          unresolved_trades?: number
          wallet_usd?: number
          win_rate?: number
          win_streak?: number
        }
        Update: {
          account_currency?: string
          account_hedging_mode?: string
          account_leverage?: number | null
          account_size?: number | null
          account_type?: string
          allowed_instruments?: string[] | null
          auto_post_enabled?: boolean
          auto_scan_reminders?: boolean
          avatar_url?: string | null
          cash_ngn?: number
          community_outcome_reminders?: boolean
          consistency_rule_cap_pct?: number | null
          created_at?: string
          creator_access_granted?: boolean
          creator_earnings_ngn?: number
          credits?: number
          current_balance?: number | null
          display_name?: string | null
          followers_count?: number
          following_count?: number
          free_scans_expires_at?: string | null
          free_scans_remaining?: number
          handle?: string
          has_seen_demo_scan?: boolean
          id?: string
          instrument_type?: string
          last_daily_free_on?: string | null
          lot_sizing_mode?: string
          max_daily_drawdown_pct?: number | null
          max_drawdown?: number
          max_overall_drawdown_pct?: number | null
          min_trading_days?: number | null
          no_time_limit?: boolean
          onboarding_ad_scans_allowed?: number
          onboarding_ad_scans_used?: number
          onboarding_free_scans_granted?: number
          onboarding_free_scans_used?: number
          payout_approved?: boolean
          phase_time_limit_days?: number | null
          profit_target_unit?: string
          profit_target_value?: number | null
          prop_firm_name?: string | null
          prop_firm_stage?: string | null
          purchased_credits?: number
          referral_count?: number
          referral_credits?: number
          referral_credits_earned?: number
          referred_by?: string | null
          risk_per_trade_pct?: number | null
          risk_profile?: string
          roi?: number
          settled_trades?: number
          signup_bonus_claimed?: boolean
          subscription_credits?: number
          subscription_daily_credits?: number
          subscription_entitlement_id?: string | null
          subscription_expires_at?: string | null
          subscription_last_refill_on?: string | null
          subscription_next_refill_at?: string | null
          subscription_notifications?: boolean
          subscription_plan?: string | null
          timezone?: string | null
          unresolved_trades?: number
          wallet_usd?: number
          win_rate?: number
          win_streak?: number
        }
        Relationships: []
      }
      push_subscriptions: {
        Row: {
          auth: string
          created_at: string
          endpoint: string
          failure_count: number
          id: string
          p256dh: string
          updated_at: string
          user_agent: string | null
          user_id: string
        }
        Insert: {
          auth: string
          created_at?: string
          endpoint: string
          failure_count?: number
          id?: string
          p256dh: string
          updated_at?: string
          user_agent?: string | null
          user_id: string
        }
        Update: {
          auth?: string
          created_at?: string
          endpoint?: string
          failure_count?: number
          id?: string
          p256dh?: string
          updated_at?: string
          user_agent?: string | null
          user_id?: string
        }
        Relationships: []
      }
      referrals: {
        Row: {
          created_at: string
          id: string
          paid_at: string | null
          referred_reward: number
          referred_user_id: string
          referrer_id: string
          referrer_reward: number
          status: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          id?: string
          paid_at?: string | null
          referred_reward?: number
          referred_user_id: string
          referrer_id: string
          referrer_reward?: number
          status?: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          paid_at?: string | null
          referred_reward?: number
          referred_user_id?: string
          referrer_id?: string
          referrer_reward?: number
          status?: string
          updated_at?: string
        }
        Relationships: []
      }
      scan_alerts: {
        Row: {
          cancelled_reason: string | null
          created_at: string
          dismissed: boolean
          id: string
          last_error: string | null
          next_retry_at: string | null
          note: string | null
          notified_at: string | null
          pair: string
          processing_at: string | null
          push_sent_at: string | null
          remind_at: string
          reminder_type: string
          retry_count: number
          scan_job_id: string | null
          status: string
          timeframe: string | null
          trade_id: string | null
          updated_at: string
          user_id: string
          zone_label: string
        }
        Insert: {
          cancelled_reason?: string | null
          created_at?: string
          dismissed?: boolean
          id?: string
          last_error?: string | null
          next_retry_at?: string | null
          note?: string | null
          notified_at?: string | null
          pair: string
          processing_at?: string | null
          push_sent_at?: string | null
          remind_at?: string
          reminder_type?: string
          retry_count?: number
          scan_job_id?: string | null
          status?: string
          timeframe?: string | null
          trade_id?: string | null
          updated_at?: string
          user_id: string
          zone_label: string
        }
        Update: {
          cancelled_reason?: string | null
          created_at?: string
          dismissed?: boolean
          id?: string
          last_error?: string | null
          next_retry_at?: string | null
          note?: string | null
          notified_at?: string | null
          pair?: string
          processing_at?: string | null
          push_sent_at?: string | null
          remind_at?: string
          reminder_type?: string
          retry_count?: number
          scan_job_id?: string | null
          status?: string
          timeframe?: string | null
          trade_id?: string | null
          updated_at?: string
          user_id?: string
          zone_label?: string
        }
        Relationships: [
          {
            foreignKeyName: "scan_alerts_trade_id_fkey"
            columns: ["trade_id"]
            isOneToOne: false
            referencedRelation: "trades"
            referencedColumns: ["id"]
          },
        ]
      }
      scan_analysis_cache: {
        Row: {
          analysis: Json
          created_at: string
          request_hash: string
          user_id: string
        }
        Insert: {
          analysis: Json
          created_at?: string
          request_hash: string
          user_id: string
        }
        Update: {
          analysis?: Json
          created_at?: string
          request_hash?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "scan_analysis_cache_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "scan_analysis_cache_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles_public"
            referencedColumns: ["id"]
          },
        ]
      }
      scan_credit_charges: {
        Row: {
          completed_at: string | null
          cost_credits: number
          created_at: string
          debit_status: string
          debit_tx_id: string | null
          free_scan_consumed: boolean
          free_scan_restored: boolean
          id: string
          idempotency_key: string | null
          purchased_credits_deducted: number
          referral_credits_deducted: number
          refund_reason: string | null
          refund_status: string
          refund_tx_id: string | null
          refunded_at: string | null
          refunded_purchased_credits: number
          refunded_referral_credits: number
          refunded_subscription_credits: number
          refunded_wallet_credits: number
          scan_job_id: string | null
          subscription_credits_deducted: number
          subscription_daily_credits_snapshot: number | null
          subscription_expires_at_snapshot: string | null
          subscription_next_refill_at_snapshot: string | null
          subscription_plan_snapshot: string | null
          subscription_refill_on_snapshot: string | null
          subscription_tx_id_snapshot: string | null
          trade_id: string | null
          updated_at: string
          user_id: string
          wallet_credits_deducted: number
        }
        Insert: {
          completed_at?: string | null
          cost_credits?: number
          created_at?: string
          debit_status?: string
          debit_tx_id?: string | null
          free_scan_consumed?: boolean
          free_scan_restored?: boolean
          id?: string
          idempotency_key?: string | null
          purchased_credits_deducted?: number
          referral_credits_deducted?: number
          refund_reason?: string | null
          refund_status?: string
          refund_tx_id?: string | null
          refunded_at?: string | null
          refunded_purchased_credits?: number
          refunded_referral_credits?: number
          refunded_subscription_credits?: number
          refunded_wallet_credits?: number
          scan_job_id?: string | null
          subscription_credits_deducted?: number
          subscription_daily_credits_snapshot?: number | null
          subscription_expires_at_snapshot?: string | null
          subscription_next_refill_at_snapshot?: string | null
          subscription_plan_snapshot?: string | null
          subscription_refill_on_snapshot?: string | null
          subscription_tx_id_snapshot?: string | null
          trade_id?: string | null
          updated_at?: string
          user_id: string
          wallet_credits_deducted?: number
        }
        Update: {
          completed_at?: string | null
          cost_credits?: number
          created_at?: string
          debit_status?: string
          debit_tx_id?: string | null
          free_scan_consumed?: boolean
          free_scan_restored?: boolean
          id?: string
          idempotency_key?: string | null
          purchased_credits_deducted?: number
          referral_credits_deducted?: number
          refund_reason?: string | null
          refund_status?: string
          refund_tx_id?: string | null
          refunded_at?: string | null
          refunded_purchased_credits?: number
          refunded_referral_credits?: number
          refunded_subscription_credits?: number
          refunded_wallet_credits?: number
          scan_job_id?: string | null
          subscription_credits_deducted?: number
          subscription_daily_credits_snapshot?: number | null
          subscription_expires_at_snapshot?: string | null
          subscription_next_refill_at_snapshot?: string | null
          subscription_plan_snapshot?: string | null
          subscription_refill_on_snapshot?: string | null
          subscription_tx_id_snapshot?: string | null
          trade_id?: string | null
          updated_at?: string
          user_id?: string
          wallet_credits_deducted?: number
        }
        Relationships: []
      }
      scan_field_map: {
        Row: {
          id: string
          mapping: Json
          updated_at: string
        }
        Insert: {
          id?: string
          mapping?: Json
          updated_at?: string
        }
        Update: {
          id?: string
          mapping?: Json
          updated_at?: string
        }
        Relationships: []
      }
      scan_jobs: {
        Row: {
          attempts: number
          created_at: string
          error_code: string | null
          execution_token: string | null
          finished_at: string | null
          id: string
          idempotency_key: string | null
          input: Json
          result: Json | null
          started_at: string | null
          status: string
          trade_id: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          attempts?: number
          created_at?: string
          error_code?: string | null
          execution_token?: string | null
          finished_at?: string | null
          id?: string
          idempotency_key?: string | null
          input: Json
          result?: Json | null
          started_at?: string | null
          status?: string
          trade_id?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          attempts?: number
          created_at?: string
          error_code?: string | null
          execution_token?: string | null
          finished_at?: string | null
          id?: string
          idempotency_key?: string | null
          input?: Json
          result?: Json | null
          started_at?: string | null
          status?: string
          trade_id?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      scan_log: {
        Row: {
          account_id: string | null
          created_at: string
          entry: number | null
          filters: Json
          gates: Json | null
          gates_passed: number | null
          gates_total: number | null
          id: string
          model_output: Json | null
          overridden: boolean
          override_reason: string | null
          overrides: Json
          prompt_version: string | null
          score: number | null
          sl: number | null
          tp: number | null
          tp1: number | null
          tp2: number | null
          tp3: number | null
          trade_id: string | null
          user_id: string
          verdict: string | null
        }
        Insert: {
          account_id?: string | null
          created_at?: string
          entry?: number | null
          filters?: Json
          gates?: Json | null
          gates_passed?: number | null
          gates_total?: number | null
          id?: string
          model_output?: Json | null
          overridden?: boolean
          override_reason?: string | null
          overrides?: Json
          prompt_version?: string | null
          score?: number | null
          sl?: number | null
          tp?: number | null
          tp1?: number | null
          tp2?: number | null
          tp3?: number | null
          trade_id?: string | null
          user_id: string
          verdict?: string | null
        }
        Update: {
          account_id?: string | null
          created_at?: string
          entry?: number | null
          filters?: Json
          gates?: Json | null
          gates_passed?: number | null
          gates_total?: number | null
          id?: string
          model_output?: Json | null
          overridden?: boolean
          override_reason?: string | null
          overrides?: Json
          prompt_version?: string | null
          score?: number | null
          sl?: number | null
          tp?: number | null
          tp1?: number | null
          tp2?: number | null
          tp3?: number | null
          trade_id?: string | null
          user_id?: string
          verdict?: string | null
        }
        Relationships: []
      }
      scan_outcomes: {
        Row: {
          created_at: string
          detail: string | null
          entry: number | null
          evaluated_at: string | null
          gates_passed: number | null
          manual: boolean
          outcome: string
          pair: string
          scanned_at: string
          sl: number | null
          timeframe: string | null
          tp: number | null
          tp1: number | null
          tp2: number | null
          tp3: number | null
          trade_bias: string | null
          trade_id: string
          trade_type: string | null
          updated_at: string
          user_id: string
          verdict_kind: string
        }
        Insert: {
          created_at?: string
          detail?: string | null
          entry?: number | null
          evaluated_at?: string | null
          gates_passed?: number | null
          manual?: boolean
          outcome?: string
          pair: string
          scanned_at?: string
          sl?: number | null
          timeframe?: string | null
          tp?: number | null
          tp1?: number | null
          tp2?: number | null
          tp3?: number | null
          trade_bias?: string | null
          trade_id: string
          trade_type?: string | null
          updated_at?: string
          user_id: string
          verdict_kind: string
        }
        Update: {
          created_at?: string
          detail?: string | null
          entry?: number | null
          evaluated_at?: string | null
          gates_passed?: number | null
          manual?: boolean
          outcome?: string
          pair?: string
          scanned_at?: string
          sl?: number | null
          timeframe?: string | null
          tp?: number | null
          tp1?: number | null
          tp2?: number | null
          tp3?: number | null
          trade_bias?: string | null
          trade_id?: string
          trade_type?: string | null
          updated_at?: string
          user_id?: string
          verdict_kind?: string
        }
        Relationships: [
          {
            foreignKeyName: "scan_outcomes_trade_id_fkey"
            columns: ["trade_id"]
            isOneToOne: true
            referencedRelation: "trades"
            referencedColumns: ["id"]
          },
        ]
      }
      social_links: {
        Row: {
          channel_id: string | null
          platform: string
          updated_at: string
          url: string | null
        }
        Insert: {
          channel_id?: string | null
          platform: string
          updated_at?: string
          url?: string | null
        }
        Update: {
          channel_id?: string | null
          platform?: string
          updated_at?: string
          url?: string | null
        }
        Relationships: []
      }
      social_task_claims: {
        Row: {
          amount: number
          created_at: string
          fingerprint: string
          id: string
          platform: string
          user_id: string
          verified: boolean
        }
        Insert: {
          amount: number
          created_at?: string
          fingerprint: string
          id?: string
          platform: string
          user_id: string
          verified?: boolean
        }
        Update: {
          amount?: number
          created_at?: string
          fingerprint?: string
          id?: string
          platform?: string
          user_id?: string
          verified?: boolean
        }
        Relationships: []
      }
      trade_comments: {
        Row: {
          body: string
          created_at: string
          id: string
          trade_id: string
          updated_at: string
          user_id: string
        }
        Insert: {
          body: string
          created_at?: string
          id?: string
          trade_id: string
          updated_at?: string
          user_id: string
        }
        Update: {
          body?: string
          created_at?: string
          id?: string
          trade_id?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "trade_comments_trade_id_fkey"
            columns: ["trade_id"]
            isOneToOne: false
            referencedRelation: "trades"
            referencedColumns: ["id"]
          },
        ]
      }
      trade_likes: {
        Row: {
          created_at: string
          trade_id: string
          user_id: string
        }
        Insert: {
          created_at?: string
          trade_id: string
          user_id: string
        }
        Update: {
          created_at?: string
          trade_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "trade_likes_trade_id_fkey"
            columns: ["trade_id"]
            isOneToOne: false
            referencedRelation: "trades"
            referencedColumns: ["id"]
          },
        ]
      }
      trade_unlocks: {
        Row: {
          cost: number
          credit_source_type: string
          purchased_cost: number
          trade_id: string
          unlocked_at: string
          user_id: string
        }
        Insert: {
          cost: number
          credit_source_type?: string
          purchased_cost?: number
          trade_id: string
          unlocked_at?: string
          user_id: string
        }
        Update: {
          cost?: number
          credit_source_type?: string
          purchased_cost?: number
          trade_id?: string
          unlocked_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "trade_unlocks_trade_id_fkey"
            columns: ["trade_id"]
            isOneToOne: false
            referencedRelation: "trades"
            referencedColumns: ["id"]
          },
        ]
      }
      subscription_notifications: {
        Row: {
          cancelled_reason: string | null
          created_at: string
          daily_credits: number
          dismissed: boolean
          entitlement_id: string
          expires_at: string
          id: string
          last_error: string | null
          milestone: string
          next_retry_at: string | null
          notified_at: string | null
          plan_name: string
          processing_at: string | null
          push_sent_at: string | null
          remind_at: string
          retry_count: number
          source_reference: string | null
          status: string
          updated_at: string
          user_id: string
        }
        Insert: {
          cancelled_reason?: string | null
          created_at?: string
          daily_credits?: number
          dismissed?: boolean
          entitlement_id: string
          expires_at: string
          id?: string
          last_error?: string | null
          milestone: string
          next_retry_at?: string | null
          notified_at?: string | null
          plan_name: string
          processing_at?: string | null
          push_sent_at?: string | null
          remind_at: string
          retry_count?: number
          source_reference?: string | null
          status?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          cancelled_reason?: string | null
          created_at?: string
          daily_credits?: number
          dismissed?: boolean
          entitlement_id?: string
          expires_at?: string
          id?: string
          last_error?: string | null
          milestone?: string
          next_retry_at?: string | null
          notified_at?: string | null
          plan_name?: string
          processing_at?: string | null
          push_sent_at?: string | null
          remind_at?: string
          retry_count?: number
          source_reference?: string | null
          status?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      trades: {
        Row: {
          account_id: string | null
          closed_at: string | null
          comments_count: number
          confidence_pct: number | null
          created_at: string
          detected_position: Json | null
          direction: string
          entry: number | null
          entry_window_minutes: number | null
          execution_state: string | null
          execution_updated_at: string | null
          flags: Json | null
          followed_plan: boolean | null
          gates: Json | null
          gates_passed: number | null
          id: string
          image_url: string | null
          invalidation_reason: string | null
          invalidation_triggered: boolean | null
          likes_count: number
          management_action: string | null
          management_invalidation: string | null
          management_new_sl: number | null
          management_next_check: string | null
          management_reasoning: string | null
          manual_note: string | null
          market: string
          note: string | null
          open_position: Json | null
          outcome_platform: string | null
          outcome_provenance: string | null
          outcome_reported_at: string | null
          outcome_reported_by: string | null
          outcome_target: string | null
          overall_rationale: string | null
          pair: string
          pending_entry: number | null
          pending_lot_size: number | null
          pending_order_type: string | null
          pending_sl: number | null
          pending_tp: number | null
          position_key: string | null
          prop_firm_notes: string | null
          recheck_at: string | null
          recheck_notified_at: string | null
          resolution_deadline_at: string | null
          result_currency: number | null
          result_r: number | null
          risk_assessment: string | null
          risk_reward_ratio: number | null
          scan_audit: Json | null
          scan_duration_ms: number | null
          scan_id: string | null
          scan_mode: string
          scanned_at: string | null
          score: number | null
          settled_at: string | null
          settlement_note: string | null
          settlement_proof_path: string | null
          settlement_verified: boolean
          shared: boolean
          sl: number | null
          source: string
          status: string
          timeframe: string
          tp: number | null
          tp1: number | null
          tp2: number | null
          tp3: number | null
          trade_bias: string | null
          trade_type: string
          trigger_note: string | null
          trigger_proof_path: string | null
          trigger_verified: boolean
          triggered_at: string | null
          unlock_cost: number
          unpublished_at: string | null
          unresolved: boolean
          unresolved_at: string | null
          user_id: string
          user_outcome: string | null
          verification_method: string | null
        }
        Insert: {
          account_id?: string | null
          closed_at?: string | null
          comments_count?: number
          confidence_pct?: number | null
          created_at?: string
          detected_position?: Json | null
          direction?: string
          entry?: number | null
          entry_window_minutes?: number | null
          execution_state?: string | null
          execution_updated_at?: string | null
          flags?: Json | null
          followed_plan?: boolean | null
          gates?: Json | null
          gates_passed?: number | null
          id?: string
          image_url?: string | null
          invalidation_reason?: string | null
          invalidation_triggered?: boolean | null
          likes_count?: number
          management_action?: string | null
          management_invalidation?: string | null
          management_new_sl?: number | null
          management_next_check?: string | null
          management_reasoning?: string | null
          manual_note?: string | null
          market: string
          note?: string | null
          open_position?: Json | null
          outcome_platform?: string | null
          outcome_provenance?: string | null
          outcome_reported_at?: string | null
          outcome_reported_by?: string | null
          outcome_target?: string | null
          overall_rationale?: string | null
          pair: string
          pending_entry?: number | null
          pending_lot_size?: number | null
          pending_order_type?: string | null
          pending_sl?: number | null
          pending_tp?: number | null
          position_key?: string | null
          prop_firm_notes?: string | null
          recheck_at?: string | null
          recheck_notified_at?: string | null
          resolution_deadline_at?: string | null
          result_currency?: number | null
          result_r?: number | null
          risk_assessment?: string | null
          risk_reward_ratio?: number | null
          scan_audit?: Json | null
          scan_duration_ms?: number | null
          scan_id?: string | null
          scan_mode?: string
          scanned_at?: string | null
          score?: number | null
          settled_at?: string | null
          settlement_note?: string | null
          settlement_proof_path?: string | null
          settlement_verified?: boolean
          shared?: boolean
          sl?: number | null
          source?: string
          status?: string
          timeframe: string
          tp?: number | null
          tp1?: number | null
          tp2?: number | null
          tp3?: number | null
          trade_bias?: string | null
          trade_type?: string
          trigger_note?: string | null
          trigger_proof_path?: string | null
          trigger_verified?: boolean
          triggered_at?: string | null
          unlock_cost?: number
          unpublished_at?: string | null
          unresolved?: boolean
          unresolved_at?: string | null
          user_id: string
          user_outcome?: string | null
          verification_method?: string | null
        }
        Update: {
          account_id?: string | null
          closed_at?: string | null
          comments_count?: number
          confidence_pct?: number | null
          created_at?: string
          detected_position?: Json | null
          direction?: string
          entry?: number | null
          entry_window_minutes?: number | null
          execution_state?: string | null
          execution_updated_at?: string | null
          flags?: Json | null
          followed_plan?: boolean | null
          gates?: Json | null
          gates_passed?: number | null
          id?: string
          image_url?: string | null
          invalidation_reason?: string | null
          invalidation_triggered?: boolean | null
          likes_count?: number
          management_action?: string | null
          management_invalidation?: string | null
          management_new_sl?: number | null
          management_next_check?: string | null
          management_reasoning?: string | null
          manual_note?: string | null
          market?: string
          note?: string | null
          open_position?: Json | null
          outcome_platform?: string | null
          outcome_provenance?: string | null
          outcome_reported_at?: string | null
          outcome_reported_by?: string | null
          outcome_target?: string | null
          overall_rationale?: string | null
          pair?: string
          pending_entry?: number | null
          pending_lot_size?: number | null
          pending_order_type?: string | null
          pending_sl?: number | null
          pending_tp?: number | null
          position_key?: string | null
          prop_firm_notes?: string | null
          recheck_at?: string | null
          recheck_notified_at?: string | null
          resolution_deadline_at?: string | null
          result_currency?: number | null
          result_r?: number | null
          risk_assessment?: string | null
          risk_reward_ratio?: number | null
          scan_audit?: Json | null
          scan_duration_ms?: number | null
          scan_id?: string | null
          scan_mode?: string
          scanned_at?: string | null
          score?: number | null
          settled_at?: string | null
          settlement_note?: string | null
          settlement_proof_path?: string | null
          settlement_verified?: boolean
          shared?: boolean
          sl?: number | null
          source?: string
          status?: string
          timeframe?: string
          tp?: number | null
          tp1?: number | null
          tp2?: number | null
          tp3?: number | null
          trade_bias?: string | null
          trade_type?: string
          trigger_note?: string | null
          trigger_proof_path?: string | null
          trigger_verified?: boolean
          triggered_at?: string | null
          unlock_cost?: number
          unpublished_at?: string | null
          unresolved?: boolean
          unresolved_at?: string | null
          user_id?: string
          user_outcome?: string | null
          verification_method?: string | null
        }
        Relationships: []
      }
      trading_accounts: {
        Row: {
          created_at: string
          current_balance: number
          daily_loss_limit: number | null
          id: string
          last_updated: string
          max_drawdown: number | null
          name: string
          risk_multiplier: number
          starting_balance: number
          type: string
          user_id: string
        }
        Insert: {
          created_at?: string
          current_balance?: number
          daily_loss_limit?: number | null
          id?: string
          last_updated?: string
          max_drawdown?: number | null
          name?: string
          risk_multiplier?: number
          starting_balance?: number
          type?: string
          user_id: string
        }
        Update: {
          created_at?: string
          current_balance?: number
          daily_loss_limit?: number | null
          id?: string
          last_updated?: string
          max_drawdown?: number | null
          name?: string
          risk_multiplier?: number
          starting_balance?: number
          type?: string
          user_id?: string
        }
        Relationships: []
      }
      tutorial_links: {
        Row: {
          created_at: string
          description: string | null
          duration: string | null
          id: string
          sort_order: number
          title: string
          topic: string
          updated_at: string
          url: string
        }
        Insert: {
          created_at?: string
          description?: string | null
          duration?: string | null
          id?: string
          sort_order?: number
          title: string
          topic: string
          updated_at?: string
          url: string
        }
        Update: {
          created_at?: string
          description?: string | null
          duration?: string | null
          id?: string
          sort_order?: number
          title?: string
          topic?: string
          updated_at?: string
          url?: string
        }
        Relationships: []
      }
      user_roles: {
        Row: {
          id: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Insert: {
          id?: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Update: {
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          user_id?: string
        }
        Relationships: []
      }
    }
    Views: {
      profiles_public: {
        Row: {
          avatar_url: string | null
          created_at: string | null
          display_name: string | null
          followers_count: number | null
          following_count: number | null
          handle: string | null
          id: string | null
          max_drawdown: number | null
          roi: number | null
          settled_trades: number | null
          unresolved_trades: number | null
          win_rate: number | null
        }
        Insert: {
          avatar_url?: string | null
          created_at?: string | null
          display_name?: string | null
          followers_count?: number | null
          following_count?: number | null
          handle?: string | null
          id?: string | null
          max_drawdown?: number | null
          roi?: number | null
          settled_trades?: number | null
          unresolved_trades?: number | null
          win_rate?: number | null
        }
        Update: {
          avatar_url?: string | null
          created_at?: string | null
          display_name?: string | null
          followers_count?: number | null
          following_count?: number | null
          handle?: string | null
          id?: string | null
          max_drawdown?: number | null
          roi?: number | null
          settled_trades?: number | null
          unresolved_trades?: number | null
          win_rate?: number | null
        }
        Relationships: []
      }
    }
    Functions: {
      activate_subscription: {
        Args: {
          _daily: number
          _days: number
          _naira: number
          _plan: string
          _ref: string
          _user_id: string
        }
        Returns: undefined
      }
      adjust_credits: {
        Args: { _delta: number; _description: string; _user_id: string }
        Returns: number
      }
      admin_delete_trades_before_today: { Args: never; Returns: number }
      admin_dropoff_funnel: { Args: never; Returns: Json }
      admin_list_payouts: {
        Args: { _status?: string }
        Returns: {
          admin_note: string
          amount_ngn: number
          display_name: string
          handle: string
          id: string
          paid_at: string
          payout_details: string
          requested_at: string
          status: string
          user_id: string
        }[]
      }
      admin_list_unresolved_trades: {
        Args: never
        Returns: {
          created_at: string
          handle: string
          id: string
          pair: string
          resolution_deadline_at: string
          timeframe: string
          trade_type: string
          unresolved_at: string
          user_id: string
        }[]
      }
      admin_list_users: {
        Args: { _limit?: number; _search?: string }
        Returns: {
          avatar_url: string
          cash_ngn: number
          creator_access_granted: boolean
          creator_earnings_ngn: number
          credits: number
          display_name: string
          handle: string
          id: string
          payout_approved: boolean
          purchased_credits: number
          referral_count: number
          referral_credits_earned: number
          signup_bonus_claimed: boolean
          unresolved_trades: number
        }[]
      }
      admin_reset_free_scans: {
        Args: { _count?: number; _user_id: string }
        Returns: number
      }
      admin_resolve_payout: {
        Args: { _note?: string; _payout_id: string; _status: string }
        Returns: undefined
      }
      admin_set_creator_flags: {
        Args: {
          _creator_access?: boolean
          _payout_approved?: boolean
          _user_id: string
        }
        Returns: undefined
      }
      attach_referral: { Args: { _code: string }; Returns: Json }
      authorize_scan_job_debit: {
        Args: {
          _cost: number
          _description?: string | null
          _execution_token?: string | null
          _idempotency_key?: string | null
          _job_id: string | null
          _user_id: string
        }
        Returns: Json
      }
      award_social_task: {
        Args: {
          _fingerprint: string
          _legacy_fingerprint: string
          _platform: string
          _user_id: string
          _verified: boolean
        }
        Returns: Json
      }
      chart_storage_usage: {
        Args: never
        Returns: {
          shared_bytes: number
          shared_objects: number
          temp_bytes: number
          temp_objects: number
          total_bytes: number
          total_objects: number
        }[]
      }
      claim_daily_free_scan: { Args: never; Returns: Json }
      claim_onboarding_allowance: {
        Args: {
          _fingerprint: string
          _install_id?: string
          _ip_hash: string
          _legacy_fingerprint?: string
          _user_id: string
        }
        Returns: Json
      }
      claim_post_ad_unlock: {
        Args: { _day: string; _trade_id: string; _tz_offset_min?: number }
        Returns: Json
      }
      claim_scan_job: {
        Args: { _job_id: string; _max_running?: number }
        Returns: boolean
      }
      claim_social_task: {
        Args: {
          _fingerprint: string
          _legacy_fingerprint?: string
          _platform: string
        }
        Returns: Json
      }
      consume_ad_scan: { Args: never; Returns: Json }
      consume_free_scan: { Args: never; Returns: number }
      consume_gated_scan: { Args: never; Returns: Json }
      consume_onboarding_ad_scan: {
        Args: { _trade_type: string }
        Returns: Json
      }
      consume_onboarding_free_scan: {
        Args: { _user_id: string }
        Returns: Json
      }
      credit_topup: {
        Args: {
          _amount: number
          _naira: number
          _ref: string
          _user_id: string
        }
        Returns: undefined
      }
      credit_usd_deposit: {
        Args: { _ref: string; _usd: number; _user_id: string }
        Returns: undefined
      }
      deduct_scan_credits: {
        Args: { _amount: number; _description: string }
        Returns: number
      }
      deletable_chart_objects: {
        Args: { _limit?: number; _older_than_minutes?: number }
        Returns: {
          bytes: number
          path: string
        }[]
      }
      finish_scan_job: {
        Args: {
          _error_code: string
          _job_id: string
          _result: Json
          _status: string
          _trade_id: string
        }
        Returns: undefined
      }
      flag_unresolved_trades: { Args: never; Returns: number }
      get_my_profile: {
        Args: never
        Returns: {
          account_currency: string
          account_size: number | null
          account_type: string
          allowed_instruments: string[] | null
          auto_post_enabled: boolean
          auto_scan_reminders: boolean
          avatar_url: string | null
          cash_ngn: number
          community_outcome_reminders: boolean
          consistency_rule_cap_pct: number | null
          created_at: string
          creator_access_granted: boolean
          creator_earnings_ngn: number
          credits: number
          current_balance: number | null
          display_name: string | null
          followers_count: number
          following_count: number
          free_scans_expires_at: string | null
          free_scans_remaining: number
          handle: string
          has_seen_demo_scan: boolean
          id: string
          instrument_type: string
          last_daily_free_on: string | null
          lot_sizing_mode: string
          max_daily_drawdown_pct: number | null
          max_drawdown: number
          max_overall_drawdown_pct: number | null
          min_trading_days: number | null
          no_time_limit: boolean
          onboarding_ad_scans_allowed: number
          onboarding_ad_scans_used: number
          onboarding_free_scans_granted: number
          onboarding_free_scans_used: number
          payout_approved: boolean
          phase_time_limit_days: number | null
          profit_target_unit: string
          profit_target_value: number | null
          prop_firm_name: string | null
          prop_firm_stage: string | null
          purchased_credits: number
          referral_count: number
          referral_credits: number
          referral_credits_earned: number
          referred_by: string | null
          risk_per_trade_pct: number | null
          risk_profile: string
          roi: number
          settled_trades: number
          signup_bonus_claimed: boolean
          subscription_credits: number
          subscription_daily_credits: number
          subscription_entitlement_id: string | null
          subscription_expires_at: string | null
          subscription_last_refill_on: string | null
          subscription_next_refill_at: string | null
          subscription_notifications: boolean
          subscription_plan: string | null
          timezone: string | null
          unresolved_trades: number
          wallet_usd: number
          win_rate: number
          win_streak: number
        }[]
        SetofOptions: {
          from: "*"
          to: "profiles"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      grant_ad_unlock: { Args: never; Returns: Json }
      grant_admin_role: { Args: { _user_id: string }; Returns: undefined }
      grant_signup_bonus: {
        Args: {
          _amount: number
          _fingerprint: string
          _ip_hash: string
          _legacy_fingerprint?: string
          _user_id: string
        }
        Returns: Json
      }
      has_admin_pin: { Args: never; Returns: boolean }
      has_role: {
        Args: {
          _role: Database["public"]["Enums"]["app_role"]
          _user_id: string
        }
        Returns: boolean
      }
      mark_demo_scan_seen: { Args: never; Returns: undefined }
      onboarding_ad_status: { Args: never; Returns: Json }
      onboarding_funnel: { Args: never; Returns: Json }
      persist_completed_scan_trade: {
        Args: {
          _charge_id: string | null
          _execution_token: string | null
          _job_id: string | null
          _job_result?: Json | null
          _trade: Json
          _user_id: string
        }
        Returns: Json
      }
      post_ad_unlock_limit: {
        Args: { _day: string; _tz_offset_min: number }
        Returns: number
      }
      post_ad_unlock_status: {
        Args: { _day: string; _tz_offset_min?: number }
        Returns: Json
      }
      reconcile_stale_scan_jobs: {
        Args: { _limit?: number; _stale_after_seconds?: number }
        Returns: Json
      }
      recompute_creator_stats: {
        Args: { _user_id: string }
        Returns: undefined
      }
      refund_failed_scan_job: {
        Args: {
          _charge_id?: string | null
          _force_stale_timeout?: boolean
          _job_id: string | null
          _mark_error_code?: string | null
          _reason?: string | null
          _user_id: string
        }
        Returns: Json
      }
      refund_scan_credits: {
        Args: { _amount: number; _description: string; _user_id: string }
        Returns: number
      }
      request_payout: {
        Args: { _amount_ngn: number; _details: string }
        Returns: string
      }
      report_trade_outcome: {
        Args: {
          _action: string
          _note?: string
          _proof_path?: string
          _trade_id: string
          _user_id: string
        }
        Returns: Json
      }
      reset_subscription_credits: { Args: never; Returns: undefined }
      run_daily_subscription_refills: {
        Args: { _limit?: number }
        Returns: Json
      }
      restore_ad_scan: { Args: { _user_id: string }; Returns: undefined }
      restore_free_scan: { Args: { _user_id: string }; Returns: undefined }
      scan_gate_status: { Args: never; Returns: Json }
      schedule_subscription_notifications: {
        Args: {
          _cancel_outstanding?: boolean
          _daily: number
          _entitlement_id: string
          _expires: string
          _include_activation?: boolean
          _plan: string
          _source_ref?: string
          _user_id: string
        }
        Returns: undefined
      }
      set_admin_pin: { Args: { _pin: string }; Returns: undefined }
      set_trade_status: {
        Args: { _status: string; _trade_id: string }
        Returns: undefined
      }
      settle_referral_for_user: {
        Args: {
          _referred_reward: number
          _referrer_reward: number
          _user_id: string
        }
        Returns: Json
      }
      settle_trade: {
        Args: {
          _note?: string
          _proof_path?: string
          _result: string
          _trade_id: string
          _verified?: boolean
        }
        Returns: undefined
      }
      settle_trade_verified: {
        Args: {
          _note?: string
          _proof_path?: string
          _result: string
          _trade_id: string
          _user_id: string
          _verified?: boolean
        }
        Returns: undefined
      }
      spend_purchased_portion: {
        Args: { _amount: number; _user_id: string }
        Returns: number
      }
      subscribe_from_wallet_usd: {
        Args: {
          _daily: number
          _days: number
          _naira: number
          _plan: string
          _usd: number
          _user_id: string
        }
        Returns: number
      }
      sync_subscription_refill: {
        Args: { _user_id: string }
        Returns: Json
      }
      unlock_trade: {
        Args: { _trade_id: string }
        Returns: {
          new_balance: number
        }[]
      }
      unpublish_trade: { Args: { _trade_id: string }; Returns: undefined }
      verify_admin_pin: { Args: { _pin: string }; Returns: boolean }
    }
    Enums: {
      app_role: "admin" | "user"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      app_role: ["admin", "user"],
    },
  },
} as const
