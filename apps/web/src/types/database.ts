export type MemberRole = 'admin' | 'member' | 'child'

export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export interface Database {
  public: {
    Tables: {
      google_drive_connections: {
        Row: {
          id: string
          household_id: string
          member_id: string
          google_email: string | null
          oauth_token: string
          oauth_refresh_token: string
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          household_id: string
          member_id: string
          google_email?: string | null
          oauth_token: string
          oauth_refresh_token: string
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          household_id?: string
          member_id?: string
          google_email?: string | null
          oauth_token?: string
          oauth_refresh_token?: string
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      households: {
        Row: {
          id: string
          name: string
          timezone: string
          location_zip: string | null
          location_name: string | null
          sleep_start: string | null
          sleep_end: string | null
          parental_lock_pin_hash: string | null
          parental_lock_pin_salt: string | null
          settings: Json
          /**
           * Denormalised cache of subscriptions.tier != 'free' (PRD FR-8).
           * Billing-authoritative and SERVICE-ROLE WRITABLE ONLY: migration
           * 00030 revokes column-level UPDATE from anon/authenticated, so the
           * Stripe webhook is the sole writer. Read `subscriptions` — or better,
           * lib/entitlements.ts — for the real answer.
           */
          is_premium: boolean | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          name: string
          timezone?: string
          location_zip?: string | null
          location_name?: string | null
          sleep_start?: string | null
          sleep_end?: string | null
          parental_lock_pin_hash?: string | null
          parental_lock_pin_salt?: string | null
          settings?: Json
          is_premium?: boolean | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          name?: string
          timezone?: string
          location_zip?: string | null
          location_name?: string | null
          sleep_start?: string | null
          sleep_end?: string | null
          parental_lock_pin_hash?: string | null
          parental_lock_pin_salt?: string | null
          settings?: Json
          is_premium?: boolean | null
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      members: {
        Row: {
          id: string
          household_id: string
          user_id: string | null
          name: string
          email: string | null
          role: MemberRole
          color: string
          avatar_url: string | null
          deleted_at: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          household_id: string
          user_id?: string | null
          name: string
          email?: string | null
          role?: MemberRole
          color: string
          avatar_url?: string | null
          deleted_at?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          household_id?: string
          user_id?: string | null
          name?: string
          email?: string | null
          role?: MemberRole
          color?: string
          avatar_url?: string | null
          deleted_at?: string | null
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      events: {
        Row: {
          id: string
          household_id: string
          member_id: string | null
          title: string
          description: string | null
          start_time: string
          end_time: string | null
          all_day: boolean
          location: string | null
          color_override: string | null
          recurrence_rule: string | null
          recurrence_parent_id: string | null
          reminder_minutes: number | null
          google_event_id: string | null
          synced_calendar_id: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          household_id: string
          member_id?: string | null
          title: string
          description?: string | null
          start_time: string
          end_time?: string | null
          all_day?: boolean
          location?: string | null
          color_override?: string | null
          recurrence_rule?: string | null
          recurrence_parent_id?: string | null
          reminder_minutes?: number | null
          google_event_id?: string | null
          synced_calendar_id?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          household_id?: string
          member_id?: string | null
          title?: string
          description?: string | null
          start_time?: string
          end_time?: string | null
          all_day?: boolean
          location?: string | null
          color_override?: string | null
          recurrence_rule?: string | null
          recurrence_parent_id?: string | null
          reminder_minutes?: number | null
          google_event_id?: string | null
          synced_calendar_id?: string | null
          created_at?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'events_member_id_fkey'
            columns: ['member_id']
            isOneToOne: false
            referencedRelation: 'members'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'events_household_id_fkey'
            columns: ['household_id']
            isOneToOne: false
            referencedRelation: 'households'
            referencedColumns: ['id']
          }
        ]
      }
      tasks: {
        Row: {
          id: string
          household_id: string
          assigned_member_id: string | null
          title: string
          description: string | null
          category: string | null
          recurrence: string | null
          star_value: number
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          household_id: string
          assigned_member_id?: string | null
          title: string
          description?: string | null
          category?: string | null
          recurrence?: string | null
          star_value?: number
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          household_id?: string
          assigned_member_id?: string | null
          title?: string
          description?: string | null
          category?: string | null
          recurrence?: string | null
          star_value?: number
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      task_completions: {
        Row: {
          id: string
          task_id: string
          member_id: string
          completed_at: string
          stars_earned: number
        }
        Insert: {
          id?: string
          task_id: string
          member_id: string
          completed_at?: string
          stars_earned?: number
        }
        Update: {
          id?: string
          task_id?: string
          member_id?: string
          completed_at?: string
          stars_earned?: number
        }
        Relationships: []
      }
      lists: {
        Row: {
          id: string
          household_id: string
          name: string
          is_default: boolean
          sort_order: number
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          household_id: string
          name: string
          is_default?: boolean
          sort_order?: number
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          household_id?: string
          name?: string
          is_default?: boolean
          sort_order?: number
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      list_items: {
        Row: {
          id: string
          list_id: string
          text: string
          checked: boolean
          sort_order: number
          created_at: string
        }
        Insert: {
          id?: string
          list_id: string
          text: string
          checked?: boolean
          sort_order?: number
          created_at?: string
        }
        Update: {
          id?: string
          list_id?: string
          text?: string
          checked?: boolean
          sort_order?: number
          created_at?: string
        }
        Relationships: []
      }
      household_invites: {
        Row: {
          id: string
          household_id: string
          email: string
          token: string
          role: MemberRole
          expires_at: string
          accepted_at: string | null
          created_by: string
          created_at: string
        }
        Insert: {
          id?: string
          household_id: string
          email: string
          token: string
          role?: MemberRole
          expires_at: string
          accepted_at?: string | null
          created_by: string
          created_at?: string
        }
        Update: {
          id?: string
          household_id?: string
          email?: string
          token?: string
          role?: MemberRole
          expires_at?: string
          accepted_at?: string | null
          created_by?: string
          created_at?: string
        }
        Relationships: []
      }
      rewards: {
        Row: {
          id: string
          household_id: string
          title: string
          description: string | null
          star_cost: number
          image_url: string | null
          is_active: boolean
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          household_id: string
          title: string
          description?: string | null
          star_cost?: number
          image_url?: string | null
          is_active?: boolean
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          household_id?: string
          title?: string
          description?: string | null
          star_cost?: number
          image_url?: string | null
          is_active?: boolean
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      reward_redemptions: {
        Row: {
          id: string
          reward_id: string
          member_id: string
          stars_spent: number
          status: string
          approved_by: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          reward_id: string
          member_id: string
          stars_spent: number
          status?: string
          approved_by?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          reward_id?: string
          member_id?: string
          stars_spent?: number
          status?: string
          approved_by?: string | null
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      recipes: {
        Row: {
          id: string
          household_id: string
          title: string
          description: string | null
          ingredients: Json
          instructions: Json
          image_url: string | null
          source: string
          /** Migration 00045. Optional until that migration is applied everywhere. */
          source_url?: string | null
          tags: string[]
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          household_id: string
          title: string
          description?: string | null
          ingredients?: Json
          instructions?: Json
          image_url?: string | null
          source?: string
          source_url?: string | null
          tags?: string[]
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          household_id?: string
          title?: string
          description?: string | null
          ingredients?: Json
          instructions?: Json
          image_url?: string | null
          source?: string
          source_url?: string | null
          tags?: string[]
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      meals: {
        Row: {
          id: string
          household_id: string
          date: string
          meal_type: string
          title: string
          recipe_id: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          household_id: string
          date: string
          meal_type: string
          title: string
          recipe_id?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          household_id?: string
          date?: string
          meal_type?: string
          title?: string
          recipe_id?: string | null
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      device_links: {
        Row: {
          id: string
          household_id: string
          device_name: string
          device_type: string | null
          pairing_code: string | null
          pairing_code_expires_at: string | null
          linked_at: string | null
          last_seen_at: string | null
          device_token: string | null
          is_active: boolean
          settings: Json
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          household_id: string
          device_name?: string
          device_type?: string | null
          pairing_code?: string | null
          pairing_code_expires_at?: string | null
          linked_at?: string | null
          last_seen_at?: string | null
          device_token?: string | null
          is_active?: boolean
          settings?: Json
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          household_id?: string
          device_name?: string
          device_type?: string | null
          pairing_code?: string | null
          pairing_code_expires_at?: string | null
          linked_at?: string | null
          last_seen_at?: string | null
          device_token?: string | null
          is_active?: boolean
          settings?: Json
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      albums: {
        Row: {
          id: string
          household_id: string
          title: string
          is_screensaver: boolean
          created_at: string
        }
        Insert: {
          id?: string
          household_id: string
          title: string
          is_screensaver?: boolean
          created_at?: string
        }
        Update: {
          id?: string
          household_id?: string
          title?: string
          is_screensaver?: boolean
          created_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'albums_household_id_fkey'
            columns: ['household_id']
            isOneToOne: false
            referencedRelation: 'households'
            referencedColumns: ['id']
          }
        ]
      }
      media: {
        Row: {
          id: string
          household_id: string
          type: string
          storage_path: string
          thumbnail_path: string | null
          duration_seconds: number | null
          file_size_bytes: number
          album_id: string | null
          uploaded_by: string | null
          created_at: string
        }
        Insert: {
          id?: string
          household_id: string
          type: string
          storage_path: string
          thumbnail_path?: string | null
          duration_seconds?: number | null
          file_size_bytes: number
          album_id?: string | null
          uploaded_by?: string | null
          created_at?: string
        }
        Update: {
          id?: string
          household_id?: string
          type?: string
          storage_path?: string
          thumbnail_path?: string | null
          duration_seconds?: number | null
          file_size_bytes?: number
          album_id?: string | null
          uploaded_by?: string | null
          created_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'media_household_id_fkey'
            columns: ['household_id']
            isOneToOne: false
            referencedRelation: 'households'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'media_album_id_fkey'
            columns: ['album_id']
            isOneToOne: false
            referencedRelation: 'albums'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'media_uploaded_by_fkey'
            columns: ['uploaded_by']
            isOneToOne: false
            referencedRelation: 'members'
            referencedColumns: ['id']
          }
        ]
      }
      push_subscriptions: {
        Row: {
          id: string
          member_id: string
          household_id: string
          endpoint: string
          p256dh: string
          auth: string
          user_agent: string | null
          platform: string | null
          expo_push_token: string | null
          device_id: string | null
          created_at: string
        }
        Insert: {
          id?: string
          member_id: string
          household_id: string
          endpoint: string
          p256dh: string
          auth: string
          user_agent?: string | null
          platform?: string | null
          expo_push_token?: string | null
          device_id?: string | null
          created_at?: string
        }
        Update: {
          id?: string
          member_id?: string
          household_id?: string
          endpoint?: string
          p256dh?: string
          auth?: string
          user_agent?: string | null
          platform?: string | null
          expo_push_token?: string | null
          device_id?: string | null
          created_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'push_subscriptions_member_id_fkey'
            columns: ['member_id']
            isOneToOne: false
            referencedRelation: 'members'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'push_subscriptions_household_id_fkey'
            columns: ['household_id']
            isOneToOne: false
            referencedRelation: 'households'
            referencedColumns: ['id']
          }
        ]
      }
      imports: {
        Row: {
          id: string
          household_id: string
          uploaded_by: string | null
          source: string
          storage_path: string | null
          original_filename: string | null
          status: string
          error_message: string | null
          extracted_data: Json | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          household_id: string
          uploaded_by?: string | null
          source: string
          storage_path?: string | null
          original_filename?: string | null
          status?: string
          error_message?: string | null
          extracted_data?: Json | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          household_id?: string
          uploaded_by?: string | null
          source?: string
          storage_path?: string | null
          original_filename?: string | null
          status?: string
          error_message?: string | null
          extracted_data?: Json | null
          created_at?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'imports_household_id_fkey'
            columns: ['household_id']
            isOneToOne: false
            referencedRelation: 'households'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'imports_uploaded_by_fkey'
            columns: ['uploaded_by']
            isOneToOne: false
            referencedRelation: 'members'
            referencedColumns: ['id']
          }
        ]
      }
      import_items: {
        Row: {
          id: string
          import_id: string
          item_type: string
          data: Json
          status: string
          target_id: string | null
          created_at: string
        }
        Insert: {
          id?: string
          import_id: string
          item_type: string
          data: Json
          status?: string
          target_id?: string | null
          created_at?: string
        }
        Update: {
          id?: string
          import_id?: string
          item_type?: string
          data?: Json
          status?: string
          target_id?: string | null
          created_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'import_items_import_id_fkey'
            columns: ['import_id']
            isOneToOne: false
            referencedRelation: 'imports'
            referencedColumns: ['id']
          }
        ]
      }
      email_forwarding: {
        Row: {
          id: string
          household_id: string
          forwarding_address: string
          is_active: boolean
          created_at: string
        }
        Insert: {
          id?: string
          household_id: string
          forwarding_address: string
          is_active?: boolean
          created_at?: string
        }
        Update: {
          id?: string
          household_id?: string
          forwarding_address?: string
          is_active?: boolean
          created_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'email_forwarding_household_id_fkey'
            columns: ['household_id']
            isOneToOne: true
            referencedRelation: 'households'
            referencedColumns: ['id']
          }
        ]
      }
      synced_calendar_tokens: {
        Row: {
          synced_calendar_id: string
          oauth_token: string | null
          oauth_refresh_token: string | null
          updated_at: string
        }
        Insert: {
          synced_calendar_id: string
          oauth_token?: string | null
          oauth_refresh_token?: string | null
          updated_at?: string
        }
        Update: {
          synced_calendar_id?: string
          oauth_token?: string | null
          oauth_refresh_token?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'synced_calendar_tokens_synced_calendar_id_fkey'
            columns: ['synced_calendar_id']
            isOneToOne: true
            referencedRelation: 'synced_calendars'
            referencedColumns: ['id']
          }
        ]
      }
      synced_calendars: {
        Row: {
          id: string
          household_id: string
          member_id: string | null
          provider: string
          external_id: string | null
          display_name: string
          color: string | null
          last_synced_at: string | null
          sync_interval_minutes: number
          is_active: boolean
          write_back_enabled: boolean
          push_channel_id: string | null
          push_resource_id: string | null
          push_channel_expiry: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          household_id: string
          member_id?: string | null
          provider: string
          external_id?: string | null
          display_name: string
          color?: string | null
          last_synced_at?: string | null
          sync_interval_minutes?: number
          is_active?: boolean
          write_back_enabled?: boolean
          push_channel_id?: string | null
          push_resource_id?: string | null
          push_channel_expiry?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          household_id?: string
          member_id?: string | null
          provider?: string
          external_id?: string | null
          display_name?: string
          color?: string | null
          last_synced_at?: string | null
          sync_interval_minutes?: number
          is_active?: boolean
          write_back_enabled?: boolean
          push_channel_id?: string | null
          push_resource_id?: string | null
          push_channel_expiry?: string | null
          created_at?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'synced_calendars_household_id_fkey'
            columns: ['household_id']
            isOneToOne: false
            referencedRelation: 'households'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'synced_calendars_member_id_fkey'
            columns: ['member_id']
            isOneToOne: false
            referencedRelation: 'members'
            referencedColumns: ['id']
          }
        ]
      }
      synced_events: {
        Row: {
          id: string
          synced_calendar_id: string
          external_event_id: string
          household_id: string
          title: string
          description: string | null
          location: string | null
          start_time: string
          end_time: string
          all_day: boolean
          recurrence_rule: string | null
          provider_color: string | null
          raw_data: Json | null
          last_updated: string
        }
        Insert: {
          id?: string
          synced_calendar_id: string
          external_event_id: string
          household_id: string
          title: string
          description?: string | null
          location?: string | null
          start_time: string
          end_time: string
          all_day?: boolean
          recurrence_rule?: string | null
          provider_color?: string | null
          raw_data?: Json | null
          last_updated?: string
        }
        Update: {
          id?: string
          synced_calendar_id?: string
          external_event_id?: string
          household_id?: string
          title?: string
          description?: string | null
          location?: string | null
          start_time?: string
          end_time?: string
          all_day?: boolean
          recurrence_rule?: string | null
          provider_color?: string | null
          raw_data?: Json | null
          last_updated?: string
        }
        Relationships: [
          {
            foreignKeyName: 'synced_events_synced_calendar_id_fkey'
            columns: ['synced_calendar_id']
            isOneToOne: false
            referencedRelation: 'synced_calendars'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'synced_events_household_id_fkey'
            columns: ['household_id']
            isOneToOne: false
            referencedRelation: 'households'
            referencedColumns: ['id']
          }
        ]
      }
      notification_preferences: {
        Row: {
          id: string
          member_id: string
          event_reminders: boolean
          event_reminder_minutes: number
          task_digest: boolean
          task_digest_time: string
          quiet_hours_start: string | null
          quiet_hours_end: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          member_id: string
          event_reminders?: boolean
          event_reminder_minutes?: number
          task_digest?: boolean
          task_digest_time?: string
          quiet_hours_start?: string | null
          quiet_hours_end?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          member_id?: string
          event_reminders?: boolean
          event_reminder_minutes?: number
          task_digest?: boolean
          task_digest_time?: string
          quiet_hours_start?: string | null
          quiet_hours_end?: string | null
          created_at?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'notification_preferences_member_id_fkey'
            columns: ['member_id']
            isOneToOne: true
            referencedRelation: 'members'
            referencedColumns: ['id']
          }
        ]
      }
      sent_notifications: {
        Row: {
          id: string
          event_id: string | null
          member_id: string
          notification_type: string
          sent_at: string
        }
        Insert: {
          id?: string
          event_id?: string | null
          member_id: string
          notification_type: string
          sent_at?: string
        }
        Update: {
          id?: string
          event_id?: string | null
          member_id?: string
          notification_type?: string
          sent_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'sent_notifications_event_id_fkey'
            columns: ['event_id']
            isOneToOne: false
            referencedRelation: 'events'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'sent_notifications_member_id_fkey'
            columns: ['member_id']
            isOneToOne: false
            referencedRelation: 'members'
            referencedColumns: ['id']
          }
        ]
      }
      walmart_connections: {
        Row: {
          id: string
          household_id: string
          member_id: string
          oauth_token: string | null
          oauth_refresh_token: string | null
          is_active: boolean
          service_type: string
          created_at: string
        }
        Insert: {
          id?: string
          household_id: string
          member_id: string
          oauth_token?: string | null
          oauth_refresh_token?: string | null
          is_active?: boolean
          service_type?: string
          created_at?: string
        }
        Update: {
          id?: string
          household_id?: string
          member_id?: string
          oauth_token?: string | null
          oauth_refresh_token?: string | null
          is_active?: boolean
          service_type?: string
          created_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'walmart_connections_household_id_fkey'
            columns: ['household_id']
            isOneToOne: false
            referencedRelation: 'households'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'walmart_connections_member_id_fkey'
            columns: ['member_id']
            isOneToOne: false
            referencedRelation: 'members'
            referencedColumns: ['id']
          }
        ]
      }
      walmart_exports: {
        Row: {
          id: string
          household_id: string
          list_id: string | null
          meal_plan_date: string | null
          walmart_order_url: string | null
          status: string
          exported_by: string
          created_at: string
        }
        Insert: {
          id?: string
          household_id: string
          list_id?: string | null
          meal_plan_date?: string | null
          walmart_order_url?: string | null
          status?: string
          exported_by: string
          created_at?: string
        }
        Update: {
          id?: string
          household_id?: string
          list_id?: string | null
          meal_plan_date?: string | null
          walmart_order_url?: string | null
          status?: string
          exported_by?: string
          created_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'walmart_exports_household_id_fkey'
            columns: ['household_id']
            isOneToOne: false
            referencedRelation: 'households'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'walmart_exports_list_id_fkey'
            columns: ['list_id']
            isOneToOne: false
            referencedRelation: 'lists'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'walmart_exports_exported_by_fkey'
            columns: ['exported_by']
            isOneToOne: false
            referencedRelation: 'members'
            referencedColumns: ['id']
          }
        ]
      }
      event_members: {
        Row: {
          id: string
          event_id: string
          member_id: string
          created_at: string
        }
        Insert: {
          id?: string
          event_id: string
          member_id: string
          created_at?: string
        }
        Update: {
          id?: string
          event_id?: string
          member_id?: string
          created_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'event_members_event_id_fkey'
            columns: ['event_id']
            isOneToOne: false
            referencedRelation: 'events'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'event_members_member_id_fkey'
            columns: ['member_id']
            isOneToOne: false
            referencedRelation: 'members'
            referencedColumns: ['id']
          }
        ]
      }
      task_members: {
        Row: {
          id: string
          task_id: string
          member_id: string
          created_at: string
        }
        Insert: {
          id?: string
          task_id: string
          member_id: string
          created_at?: string
        }
        Update: {
          id?: string
          task_id?: string
          member_id?: string
          created_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'task_members_task_id_fkey'
            columns: ['task_id']
            isOneToOne: false
            referencedRelation: 'tasks'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'task_members_member_id_fkey'
            columns: ['member_id']
            isOneToOne: false
            referencedRelation: 'members'
            referencedColumns: ['id']
          }
        ]
      }
      app_config: {
        Row: {
          key: string
          value: Json
          updated_at: string
        }
        Insert: {
          key: string
          value: Json
          updated_at?: string
        }
        Update: {
          key?: string
          value?: Json
          updated_at?: string
        }
        Relationships: []
      }
      sync_conflict_log: {
        Row: {
          id: string
          event_id: string | null
          synced_calendar_id: string | null
          local_data: Json | null
          remote_data: Json | null
          winner: string
          resolved_at: string
        }
        Insert: {
          id?: string
          event_id?: string | null
          synced_calendar_id?: string | null
          local_data?: Json | null
          remote_data?: Json | null
          winner: string
          resolved_at?: string
        }
        Update: {
          id?: string
          event_id?: string | null
          synced_calendar_id?: string | null
          local_data?: Json | null
          remote_data?: Json | null
          winner?: string
          resolved_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'sync_conflict_log_event_id_fkey'
            columns: ['event_id']
            isOneToOne: false
            referencedRelation: 'events'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'sync_conflict_log_synced_calendar_id_fkey'
            columns: ['synced_calendar_id']
            isOneToOne: false
            referencedRelation: 'synced_calendars'
            referencedColumns: ['id']
          }
        ]
      }
      // ---------------------------------------------------------------
      // Monetization (migration 00033). Every one of these is written by
      // the service-role client only: `anon` and `authenticated` hold
      // SELECT and nothing else, so an Insert/Update shape here describes
      // what the webhook and the metering layer write, not what a browser
      // can attempt.
      // ---------------------------------------------------------------
      subscriptions: {
        Row: {
          id: string
          household_id: string
          stripe_customer_id: string | null
          stripe_subscription_id: string | null
          stripe_price_id: string | null
          tier: string
          status: string
          billing_interval: string | null
          current_period_start: string | null
          current_period_end: string | null
          trial_end: string | null
          cancel_at_period_end: boolean
          last_stripe_event_at: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          household_id: string
          stripe_customer_id?: string | null
          stripe_subscription_id?: string | null
          stripe_price_id?: string | null
          tier?: string
          status?: string
          billing_interval?: string | null
          current_period_start?: string | null
          current_period_end?: string | null
          trial_end?: string | null
          cancel_at_period_end?: boolean
          last_stripe_event_at?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          household_id?: string
          stripe_customer_id?: string | null
          stripe_subscription_id?: string | null
          stripe_price_id?: string | null
          tier?: string
          status?: string
          billing_interval?: string | null
          current_period_start?: string | null
          current_period_end?: string | null
          trial_end?: string | null
          cancel_at_period_end?: boolean
          last_stripe_event_at?: string | null
          created_at?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'subscriptions_household_id_fkey'
            columns: ['household_id']
            isOneToOne: true
            referencedRelation: 'households'
            referencedColumns: ['id']
          }
        ]
      }
      usage_events: {
        Row: {
          id: string
          household_id: string
          member_id: string | null
          event_type: string
          category: string
          model: string | null
          input_tokens: number
          output_tokens: number
          cost_usd: number
          metadata: Json
          created_at: string
        }
        Insert: {
          id?: string
          household_id: string
          member_id?: string | null
          event_type: string
          category: string
          model?: string | null
          input_tokens?: number
          output_tokens?: number
          cost_usd?: number
          metadata?: Json
          created_at?: string
        }
        Update: never
        Relationships: [
          {
            foreignKeyName: 'usage_events_household_id_fkey'
            columns: ['household_id']
            isOneToOne: false
            referencedRelation: 'households'
            referencedColumns: ['id']
          }
        ]
      }
      usage_counters: {
        Row: {
          household_id: string
          period_start: string
          category: string
          call_count: number
          cost_usd: number
          version: number
          updated_at: string
        }
        Insert: {
          household_id: string
          period_start: string
          category: string
          call_count?: number
          cost_usd?: number
          version?: number
          updated_at?: string
        }
        Update: {
          call_count?: number
          cost_usd?: number
          version?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'usage_counters_household_id_fkey'
            columns: ['household_id']
            isOneToOne: false
            referencedRelation: 'households'
            referencedColumns: ['id']
          }
        ]
      }
      stripe_webhook_events: {
        Row: {
          id: string
          event_type: string
          status: string
          attempts: number
          last_error: string | null
          stripe_created_at: string | null
          received_at: string
          processed_at: string | null
        }
        Insert: {
          id: string
          event_type: string
          status?: string
          attempts?: number
          last_error?: string | null
          stripe_created_at?: string | null
          received_at?: string
          processed_at?: string | null
        }
        Update: {
          status?: string
          attempts?: number
          last_error?: string | null
          processed_at?: string | null
        }
        Relationships: []
      }
      referrals: {
        Row: {
          id: string
          referrer_household_id: string
          referral_code: string
          referred_household_id: string | null
          referred_at: string | null
          converted_at: string | null
          credit_applied: boolean
          credit_applied_at: string | null
          stripe_credit_note_id: string | null
          created_at: string
        }
        Insert: {
          id?: string
          referrer_household_id: string
          referral_code: string
          referred_household_id?: string | null
          referred_at?: string | null
          converted_at?: string | null
          credit_applied?: boolean
          credit_applied_at?: string | null
          stripe_credit_note_id?: string | null
          created_at?: string
        }
        Update: {
          referred_household_id?: string | null
          referred_at?: string | null
          converted_at?: string | null
          credit_applied?: boolean
          credit_applied_at?: string | null
          stripe_credit_note_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: 'referrals_referrer_household_id_fkey'
            columns: ['referrer_household_id']
            isOneToOne: false
            referencedRelation: 'households'
            referencedColumns: ['id']
          }
        ]
      }
      grocery_affiliate_events: {
        Row: {
          id: string
          household_id: string
          member_id: string | null
          provider: string
          action: string
          product_ids: Json
          metadata: Json
          created_at: string
        }
        Insert: {
          id?: string
          household_id: string
          member_id?: string | null
          provider: string
          action: string
          product_ids?: Json
          metadata?: Json
          created_at?: string
        }
        Update: never
        Relationships: [
          {
            foreignKeyName: 'grocery_affiliate_events_household_id_fkey'
            columns: ['household_id']
            isOneToOne: false
            referencedRelation: 'households'
            referencedColumns: ['id']
          }
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      claim_stripe_webhook_event: {
        Args: {
          p_event_id: string
          p_event_type: string
          p_stripe_created_at?: string | null
        }
        Returns: boolean
      }
      /**
       * Compares a parental-lock PIN against the stored bcrypt digest INSIDE
       * the database (00032). The digest never crosses the wire, and repeated
       * wrong guesses are throttled per (household, caller). Must be called
       * with the end user's own client — the function scopes itself off
       * `auth.uid()`, so a service-role call has no caller identity and always
       * returns false.
       */
      verify_parental_pin: {
        Args: {
          p_household_id: string
          p_pin: string
        }
        Returns: boolean
      }
      /**
       * Hashes and stores a parental-lock PIN (bcrypt, cost 10). Admin-only,
       * enforced in-function via `is_household_admin`. Pass `p_pin: null` to
       * clear the PIN and disable the lock. This is the ONLY writer of
       * `households.parental_lock_pin_hash`: 00037 revokes column-level UPDATE
       * from anon/authenticated and CHECKs the column for bcrypt shape.
       */
      set_parental_pin: {
        Args: {
          p_household_id: string
          p_pin: string | null
        }
        Returns: boolean
      }
    }
    Enums: {
      [_ in never]: never
    }
  }
}

export type Tables<T extends keyof Database['public']['Tables']> = Database['public']['Tables'][T]['Row']
export type InsertTables<T extends keyof Database['public']['Tables']> = Database['public']['Tables'][T]['Insert']
export type UpdateTables<T extends keyof Database['public']['Tables']> = Database['public']['Tables'][T]['Update']

// Convenience types
export type Household = Tables<'households'>

/**
 * A household as it is allowed to reach the browser.
 *
 * The parental-lock PIN digest and its legacy salt are structurally REMOVED
 * rather than merely left unset, so that any client component reading them is a
 * compile error and not a silent regression. That is the whole reason this type
 * exists: the original defect was a server component passing `select('*')`
 * output into a client provider, which no amount of care at the call site
 * prevents from happening again.
 *
 * `parental_lock_enabled` replaces the `!!household.parental_lock_pin_hash`
 * test the UI used to perform. It carries the one bit the client legitimately
 * needs — is the lock on? — and none of the material needed to attack it.
 *
 * Produced by `toPublicHousehold` in lib/household-public.ts. Server code that
 * genuinely needs the digest (only lib/parental-lock.ts, and only as a NULL
 * test) keeps using `Household`.
 */
export type PublicHousehold = Omit<
  Household,
  'parental_lock_pin_hash' | 'parental_lock_pin_salt'
> & { parental_lock_enabled: boolean }

export type Member = Tables<'members'>
export type Event = Tables<'events'>
export type Task = Tables<'tasks'>
export type TaskCompletion = Tables<'task_completions'>
export type List = Tables<'lists'>
export type ListItem = Tables<'list_items'>
export type HouseholdInvite = Tables<'household_invites'>
export type Reward = Tables<'rewards'>
export type RewardRedemption = Tables<'reward_redemptions'>
export type DeviceLink = Tables<'device_links'>

export type Album = Tables<'albums'>
export type Media = Tables<'media'>
export type MediaType = 'photo' | 'video'

export type PushSubscription = Tables<'push_subscriptions'>
export type NotificationPreferences = Tables<'notification_preferences'>
export type SentNotification = Tables<'sent_notifications'>
export type NotificationType = 'event_reminder' | 'task_digest'

export type MealType = 'breakfast' | 'lunch' | 'dinner' | 'snack'
export type RecipeSource = 'manual' | 'ai_generated' | 'imported'
export interface RecipeIngredient { item: string; quantity: string; unit: string }
export type Recipe = Tables<'recipes'>
export type Meal = Tables<'meals'>

export type SyncedCalendar = Tables<'synced_calendars'>
export type SyncedCalendarToken = Tables<'synced_calendar_tokens'>
export type SyncedEvent = Tables<'synced_events'>
export type CalendarProvider = 'google' | 'ics' | 'outlook'
export type SyncConflictLog = Tables<'sync_conflict_log'>

export type AppConfig = Tables<'app_config'>
export type WalmartConnection = Tables<'walmart_connections'>
export type WalmartExport = Tables<'walmart_exports'>
export type WalmartExportStatus = 'pending' | 'exported' | 'ordered' | 'delivered'

export type EventMember = Tables<'event_members'>
export type TaskMember = Tables<'task_members'>

export type Import = Tables<'imports'>
export type ImportItem = Tables<'import_items'>
export type EmailForwarding = Tables<'email_forwarding'>

export type ImportSource = 'pdf' | 'photo' | 'email'
export type ImportStatus = 'pending' | 'processing' | 'ready' | 'completed' | 'failed'
export type ImportItemType = 'event' | 'task' | 'list_item'
export type ImportItemStatus = 'pending' | 'accepted' | 'discarded' | 'edited'

export interface ExtractedEvent {
  title: string
  date: string
  start_time?: string
  end_time?: string
  location?: string
  description?: string
  all_day?: boolean
}

export interface ExtractedTask {
  title: string
  description?: string
  category?: string
  assigned_to?: string
}

export interface ExtractedListItem {
  title: string
  list_name?: string
}

export interface ExtractedItems {
  items: Array<{
    type: ImportItemType
    confidence: number
    data: ExtractedEvent | ExtractedTask | ExtractedListItem
  }>
}

// AI-generated types
export interface GeneratedRecipe {
  title: string
  description: string
  ingredients: RecipeIngredient[]
  instructions: string[]
  tags: string[]
}

export interface ExtractedRecipe {
  title: string
  description: string
  ingredients: { item: string; quantity: string; unit: string }[]
  instructions: string[]
  tags: string[]
  prepTime?: number
  cookTime?: number
  servings?: number
  error?: string
}

export interface MealPreferences {
  dietary_restrictions: string[]
  cuisine_preferences: string[]
  family_size: number
  budget: 'budget' | 'moderate' | 'premium'
}

export interface GeneratedMealSlot {
  mealType: MealType
  title: string
  isExisting: boolean
  recipeId?: string
  recipe?: GeneratedRecipe
}

export interface GeneratedMealDay {
  date: string
  meals: GeneratedMealSlot[]
}

export interface GeneratedMealPlan {
  days: GeneratedMealDay[]
}
