
export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type Database = {
  
  "public": {
          Tables: {
            "group_activity": {
                  Row: {
                    "actor_id": string | null,"body": string | null,"created_at": string,"details": NonNullable<Json>,"group_id": string,"id": number,"kind": string,"request_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_id"?: string | null,"body"?: string | null,"created_at"?: string,"details"?: NonNullable<Json>,"group_id": string,"id"?: never,"kind": string,"request_id"?: string | null
                  }
                  Update: {
                    "actor_id"?: string | null,"body"?: string | null,"created_at"?: string,"details"?: NonNullable<Json>,"group_id"?: string,"id"?: never,"kind"?: string,"request_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "group_activity_actor_id_fkey"
      columns: ["actor_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "group_activity_group_id_fkey"
      columns: ["group_id"]
isOneToOne: false
      referencedRelation: "groups"
      referencedColumns: ["id"]
    }
                  ]
                },"group_members": {
                  Row: {
                    "added_at": string,"added_by": string | null,"group_id": string,"id": string,"invite_expires_at": string | null,"invite_token_hash": string | null,"invited_name": string | null,"joined_at": string | null,"left_at": string | null,"phone": string | null,"removed_by": string | null,"role": string,"status": string,"user_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "added_at"?: string,"added_by"?: string | null,"group_id": string,"id"?: string,"invite_expires_at"?: string | null,"invite_token_hash"?: string | null,"invited_name"?: string | null,"joined_at"?: string | null,"left_at"?: string | null,"phone"?: string | null,"removed_by"?: string | null,"role"?: string,"status"?: string,"user_id"?: string | null
                  }
                  Update: {
                    "added_at"?: string,"added_by"?: string | null,"group_id"?: string,"id"?: string,"invite_expires_at"?: string | null,"invite_token_hash"?: string | null,"invited_name"?: string | null,"joined_at"?: string | null,"left_at"?: string | null,"phone"?: string | null,"removed_by"?: string | null,"role"?: string,"status"?: string,"user_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "group_members_added_by_fkey"
      columns: ["added_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "group_members_group_id_fkey"
      columns: ["group_id"]
isOneToOne: false
      referencedRelation: "groups"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "group_members_removed_by_fkey"
      columns: ["removed_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "group_members_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"groups": {
                  Row: {
                    "archived_at": string | null,"created_at": string,"created_by": string | null,"creation_request_id": string | null,"description": string | null,"emoji": string,"id": string,"members_can_add": boolean,"name": string,"status": string,"theme": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "archived_at"?: string | null,"created_at"?: string,"created_by"?: string | null,"creation_request_id"?: string | null,"description"?: string | null,"emoji": string,"id"?: string,"members_can_add"?: boolean,"name": string,"status"?: string,"theme"?: string,"updated_at"?: string
                  }
                  Update: {
                    "archived_at"?: string | null,"created_at"?: string,"created_by"?: string | null,"creation_request_id"?: string | null,"description"?: string | null,"emoji"?: string,"id"?: string,"members_can_add"?: boolean,"name"?: string,"status"?: string,"theme"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "groups_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"profiles": {
                  Row: {
                    "auth_provider": string,"avatar_emoji": string | null,"avatar_url": string | null,"created_at": string,"email": string | null,"full_name": string | null,"id": string,"onboarding_completed": boolean,"phone_number": string | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "auth_provider": string,"avatar_emoji"?: string | null,"avatar_url"?: string | null,"created_at"?: string,"email"?: string | null,"full_name"?: string | null,"id": string,"onboarding_completed"?: boolean,"phone_number"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "auth_provider"?: string,"avatar_emoji"?: string | null,"avatar_url"?: string | null,"created_at"?: string,"email"?: string | null,"full_name"?: string | null,"id"?: string,"onboarding_completed"?: boolean,"phone_number"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                }
          }
          Views: {
            [_ in never]: never
          }
          Functions: {
            "accept_group_invite":
{ Args: { "p_token": string }; Returns: string
                           },
"add_group_member_by_phone":
{ Args: { "p_group_id": string,"p_name"?: string,"p_phone": string }; Returns: {
              "invite_expires_at": string,"invite_token": string,"member_id": string,"member_status": string
            }[]
                           },
"add_group_member_by_user":
{ Args: { "p_group_id": string,"p_user_id": string }; Returns: string
                           },
"create_group":
{ Args: { "p_description"?: string,"p_emoji": string,"p_name": string,"p_request_id": string,"p_theme": string }; Returns: string
                           },
"create_group_invite_link":
{ Args: { "p_group_id": string,"p_reset"?: boolean }; Returns: {
              "expires_at": string,"token": string
            }[]
                           },
"delete_group":
{ Args: { "p_group_id": string }; Returns: undefined
                           },
"disable_group_invite_link":
{ Args: { "p_group_id": string }; Returns: undefined
                           },
"get_group_activity":
{ Args: { "p_before"?: number,"p_group_id": string,"p_limit"?: number }; Returns: {
              "actor_avatar_emoji": string,"actor_avatar_url": string,"actor_id": string,"actor_name": string,"body": string,"created_at": string,"details": Json,"id": number,"kind": string,"subject_name": string
            }[]
                           },
"get_group_invite":
{ Args: { "p_token": string }; Returns: {
              "expires_at": string,"group_emoji": string,"group_id": string,"group_name": string,"group_theme": string,"invite_status": string,"invited_name": string,"inviter_name": string,"member_count": number
            }[]
                           },
"get_group_invite_link":
{ Args: { "p_group_id": string }; Returns: {
              "created_at": string,"created_by_name": string,"expires_at": string,"token": string
            }[]
                           },
"get_group_members":
{ Args: { "p_group_id": string }; Returns: {
              "added_at": string,"added_by": string,"added_by_name": string,"avatar_emoji": string,"avatar_url": string,"full_name": string,"invite_expires_at": string,"joined_at": string,"left_at": string,"member_id": string,"phone": string,"phone_last4": string,"role": string,"status": string,"user_id": string
            }[]
                           },
"leave_group":
{ Args: { "p_group_id": string }; Returns: undefined
                           },
"list_my_groups":
{ Args: Record<PropertyKey, never>; Returns: {
              "archived_at": string,"can_add_members": boolean,"created_at": string,"created_by": string,"description": string,"emoji": string,"id": string,"joined_at": string,"last_activity": Json,"member_count": number,"members_can_add": boolean,"my_balance_paise": number,"my_role": string,"name": string,"pending_count": number,"status": string,"theme": string,"updated_at": string
            }[]
                           },
"post_group_message":
{ Args: { "p_body": string,"p_group_id": string,"p_request_id"?: string }; Returns: number
                           },
"remove_group_member":
{ Args: { "p_member_id": string }; Returns: undefined
                           },
"resend_group_invite":
{ Args: { "p_member_id": string }; Returns: {
              "invite_expires_at": string,"invite_token": string
            }[]
                           },
"set_group_archived":
{ Args: { "p_archived": boolean,"p_group_id": string }; Returns: undefined
                           },
"set_group_member_role":
{ Args: { "p_member_id": string,"p_role": string }; Returns: undefined
                           },
"suggest_group_members":
{ Args: { "p_group_id": string }; Returns: {
              "avatar_emoji": string,"avatar_url": string,"full_name": string,"phone_last4": string,"shared_groups": number,"user_id": string
            }[]
                           }
          }
          Enums: {
            [_ in never]: never
          }
          CompositeTypes: {
            [_ in never]: never
          }
        }
}

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
  ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
      Row: infer R
    }
    ? R
    : never
  : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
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
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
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
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
  ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
  : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
  ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
  : never

export const Constants = {
  "public": {
          Enums: {
            
          }
        }
} as const
