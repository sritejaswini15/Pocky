
export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type Database = {
  
  "public": {
          Tables: {
            "accounts": {
                  Row: {
                    "created_at": string,"group_id": string,"id": string,"member_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"group_id": string,"id"?: string,"member_id": string
                  }
                  Update: {
                    "created_at"?: string,"group_id"?: string,"id"?: string,"member_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "accounts_group_id_fkey"
      columns: ["group_id"]
isOneToOne: false
      referencedRelation: "groups"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "accounts_member_in_group"
      columns: ["member_id","group_id"]
isOneToOne: false
      referencedRelation: "group_members"
      referencedColumns: ["id","group_id"]
    }
                  ]
                },"balance_checkins": {
                  Row: {
                    "as_of": string,"balance_paise": number,"created_at": string,"creation_request_id": string,"id": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "as_of": string,"balance_paise": number,"created_at"?: string,"creation_request_id": string,"id"?: string,"user_id": string
                  }
                  Update: {
                    "as_of"?: string,"balance_paise"?: number,"created_at"?: string,"creation_request_id"?: string,"id"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "balance_checkins_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"budgets": {
                  Row: {
                    "amount_paise": number,"category": string | null,"created_at": string,"ends_on": string | null,"id": string,"name": string | null,"period": string,"starts_on": string | null,"updated_at": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_paise": number,"category"?: string | null,"created_at"?: string,"ends_on"?: string | null,"id"?: string,"name"?: string | null,"period": string,"starts_on"?: string | null,"updated_at"?: string,"user_id": string
                  }
                  Update: {
                    "amount_paise"?: number,"category"?: string | null,"created_at"?: string,"ends_on"?: string | null,"id"?: string,"name"?: string | null,"period"?: string,"starts_on"?: string | null,"updated_at"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "budgets_category_fkey"
      columns: ["category"]
isOneToOne: false
      referencedRelation: "personal_categories"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "budgets_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"expense_approvals": {
                  Row: {
                    "created_at": string,"decision": string,"expense_id": string,"group_id": string,"id": number,"member_id": string,"note": string | null,"responded_by": string | null,"share_link_id": string | null,"suggested_share_paise": number | null,"version_number": number,"via": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"decision": string,"expense_id": string,"group_id": string,"id"?: never,"member_id": string,"note"?: string | null,"responded_by"?: string | null,"share_link_id"?: string | null,"suggested_share_paise"?: number | null,"version_number": number,"via": string
                  }
                  Update: {
                    "created_at"?: string,"decision"?: string,"expense_id"?: string,"group_id"?: string,"id"?: never,"member_id"?: string,"note"?: string | null,"responded_by"?: string | null,"share_link_id"?: string | null,"suggested_share_paise"?: number | null,"version_number"?: number,"via"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "expense_approvals_expense"
      columns: ["expense_id","group_id"]
isOneToOne: false
      referencedRelation: "expenses"
      referencedColumns: ["id","group_id"]
    },{
      foreignKeyName: "expense_approvals_member_in_group"
      columns: ["member_id","group_id"]
isOneToOne: false
      referencedRelation: "group_members"
      referencedColumns: ["id","group_id"]
    },{
      foreignKeyName: "expense_approvals_responded_by_fkey"
      columns: ["responded_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "expense_approvals_share_link_id_fkey"
      columns: ["share_link_id"]
isOneToOne: false
      referencedRelation: "expense_share_links"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "expense_approvals_version"
      columns: ["expense_id","version_number"]
isOneToOne: false
      referencedRelation: "expense_versions"
      referencedColumns: ["expense_id","version_number"]
    }
                  ]
                },"expense_bill_charge_shares": {
                  Row: {
                    "charge_id": string,"expense_id": string,"group_id": string,"member_id": string,"share_paise": number
                  }
                  ComputedFields: never
                  Insert: {
                    "charge_id": string,"expense_id": string,"group_id": string,"member_id": string,"share_paise": number
                  }
                  Update: {
                    "charge_id"?: string,"expense_id"?: string,"group_id"?: string,"member_id"?: string,"share_paise"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "expense_bill_charge_shares_charge"
      columns: ["charge_id","expense_id"]
isOneToOne: false
      referencedRelation: "expense_bill_charges"
      referencedColumns: ["id","expense_id"]
    },{
      foreignKeyName: "expense_bill_charge_shares_expense"
      columns: ["expense_id","group_id"]
isOneToOne: false
      referencedRelation: "expenses"
      referencedColumns: ["id","group_id"]
    },{
      foreignKeyName: "expense_bill_charge_shares_participant"
      columns: ["expense_id","member_id"]
isOneToOne: false
      referencedRelation: "expense_participants"
      referencedColumns: ["expense_id","member_id"]
    }
                  ]
                },"expense_bill_charges": {
                  Row: {
                    "amount_paise": number,"distribution": string,"expense_id": string,"group_id": string,"id": string,"kind": string,"label": string,"position": number
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_paise": number,"distribution": string,"expense_id": string,"group_id": string,"id"?: string,"kind": string,"label": string,"position": number
                  }
                  Update: {
                    "amount_paise"?: number,"distribution"?: string,"expense_id"?: string,"group_id"?: string,"id"?: string,"kind"?: string,"label"?: string,"position"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "expense_bill_charges_expense"
      columns: ["expense_id","group_id"]
isOneToOne: false
      referencedRelation: "expenses"
      referencedColumns: ["id","group_id"]
    }
                  ]
                },"expense_bill_item_shares": {
                  Row: {
                    "expense_id": string,"group_id": string,"item_id": string,"member_id": string,"share_paise": number,"weight": number | null
                  }
                  ComputedFields: never
                  Insert: {
                    "expense_id": string,"group_id": string,"item_id": string,"member_id": string,"share_paise": number,"weight"?: number | null
                  }
                  Update: {
                    "expense_id"?: string,"group_id"?: string,"item_id"?: string,"member_id"?: string,"share_paise"?: number,"weight"?: number | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "expense_bill_item_shares_expense"
      columns: ["expense_id","group_id"]
isOneToOne: false
      referencedRelation: "expenses"
      referencedColumns: ["id","group_id"]
    },{
      foreignKeyName: "expense_bill_item_shares_item"
      columns: ["item_id","expense_id"]
isOneToOne: false
      referencedRelation: "expense_bill_items"
      referencedColumns: ["id","expense_id"]
    },{
      foreignKeyName: "expense_bill_item_shares_participant"
      columns: ["expense_id","member_id"]
isOneToOne: false
      referencedRelation: "expense_participants"
      referencedColumns: ["expense_id","member_id"]
    }
                  ]
                },"expense_bill_items": {
                  Row: {
                    "amount_paise": number,"expense_id": string,"group_id": string,"id": string,"name": string,"position": number,"quantity": number | null,"split_method": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_paise": number,"expense_id": string,"group_id": string,"id"?: string,"name": string,"position": number,"quantity"?: number | null,"split_method"?: string | null
                  }
                  Update: {
                    "amount_paise"?: number,"expense_id"?: string,"group_id"?: string,"id"?: string,"name"?: string,"position"?: number,"quantity"?: number | null,"split_method"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "expense_bill_items_expense"
      columns: ["expense_id","group_id"]
isOneToOne: false
      referencedRelation: "expenses"
      referencedColumns: ["id","group_id"]
    }
                  ]
                },"expense_item_consumers": {
                  Row: {
                    "expense_id": string,"group_id": string,"item_id": string,"member_id": string,"share_paise": number,"units": number | null
                  }
                  ComputedFields: never
                  Insert: {
                    "expense_id": string,"group_id": string,"item_id": string,"member_id": string,"share_paise": number,"units"?: number | null
                  }
                  Update: {
                    "expense_id"?: string,"group_id"?: string,"item_id"?: string,"member_id"?: string,"share_paise"?: number,"units"?: number | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "expense_item_consumers_expense"
      columns: ["expense_id","group_id"]
isOneToOne: false
      referencedRelation: "expenses"
      referencedColumns: ["id","group_id"]
    },{
      foreignKeyName: "expense_item_consumers_item"
      columns: ["item_id","expense_id"]
isOneToOne: false
      referencedRelation: "expense_items"
      referencedColumns: ["id","expense_id"]
    },{
      foreignKeyName: "expense_item_consumers_participant"
      columns: ["expense_id","member_id"]
isOneToOne: false
      referencedRelation: "expense_participants"
      referencedColumns: ["expense_id","member_id"]
    }
                  ]
                },"expense_items": {
                  Row: {
                    "amount_paise": number | null,"expense_id": string,"group_id": string,"id": string,"name": string,"position": number,"quantity": number,"split_method": string,"unit_price_paise": number
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_paise"?: never,"expense_id": string,"group_id": string,"id"?: string,"name": string,"position": number,"quantity": number,"split_method"?: string,"unit_price_paise": number
                  }
                  Update: {
                    "amount_paise"?: never,"expense_id"?: string,"group_id"?: string,"id"?: string,"name"?: string,"position"?: number,"quantity"?: number,"split_method"?: string,"unit_price_paise"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "expense_items_expense"
      columns: ["expense_id","group_id"]
isOneToOne: false
      referencedRelation: "expenses"
      referencedColumns: ["id","group_id"]
    }
                  ]
                },"expense_participants": {
                  Row: {
                    "expense_id": string,"group_id": string,"member_id": string,"percentage_basis_points": number | null,"position": number,"share_count": number | null,"share_paise": number
                  }
                  ComputedFields: never
                  Insert: {
                    "expense_id": string,"group_id": string,"member_id": string,"percentage_basis_points"?: number | null,"position": number,"share_count"?: number | null,"share_paise": number
                  }
                  Update: {
                    "expense_id"?: string,"group_id"?: string,"member_id"?: string,"percentage_basis_points"?: number | null,"position"?: number,"share_count"?: number | null,"share_paise"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "expense_participants_expense"
      columns: ["expense_id","group_id"]
isOneToOne: false
      referencedRelation: "expenses"
      referencedColumns: ["id","group_id"]
    },{
      foreignKeyName: "expense_participants_member_in_group"
      columns: ["member_id","group_id"]
isOneToOne: false
      referencedRelation: "group_members"
      referencedColumns: ["id","group_id"]
    }
                  ]
                },"expense_refund_shares": {
                  Row: {
                    "amount_paise": number,"expense_id": string,"group_id": string,"member_id": string,"refund_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_paise": number,"expense_id": string,"group_id": string,"member_id": string,"refund_id": string
                  }
                  Update: {
                    "amount_paise"?: number,"expense_id"?: string,"group_id"?: string,"member_id"?: string,"refund_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "expense_refund_shares_participant"
      columns: ["expense_id","member_id"]
isOneToOne: false
      referencedRelation: "expense_participants"
      referencedColumns: ["expense_id","member_id"]
    },{
      foreignKeyName: "expense_refund_shares_refund"
      columns: ["refund_id","group_id"]
isOneToOne: false
      referencedRelation: "expense_refunds"
      referencedColumns: ["id","group_id"]
    }
                  ]
                },"expense_refunds": {
                  Row: {
                    "amount_paise": number,"created_at": string,"creation_request_id": string | null,"expense_id": string,"group_id": string,"id": string,"note": string | null,"received_by": string,"recorded_by": string | null,"refund_date": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_paise": number,"created_at"?: string,"creation_request_id"?: string | null,"expense_id": string,"group_id": string,"id"?: string,"note"?: string | null,"received_by": string,"recorded_by"?: string | null,"refund_date": string
                  }
                  Update: {
                    "amount_paise"?: number,"created_at"?: string,"creation_request_id"?: string | null,"expense_id"?: string,"group_id"?: string,"id"?: string,"note"?: string | null,"received_by"?: string,"recorded_by"?: string | null,"refund_date"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "expense_refunds_expense"
      columns: ["expense_id","group_id"]
isOneToOne: false
      referencedRelation: "expenses"
      referencedColumns: ["id","group_id"]
    },{
      foreignKeyName: "expense_refunds_receiver_in_group"
      columns: ["received_by","group_id"]
isOneToOne: false
      referencedRelation: "group_members"
      referencedColumns: ["id","group_id"]
    },{
      foreignKeyName: "expense_refunds_recorded_by_fkey"
      columns: ["recorded_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"expense_share_links": {
                  Row: {
                    "created_at": string,"created_by": string | null,"expense_id": string,"expires_at": string,"group_id": string,"id": string,"member_id": string,"revoked_at": string | null,"token_hash": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"expense_id": string,"expires_at": string,"group_id": string,"id"?: string,"member_id": string,"revoked_at"?: string | null,"token_hash": string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"expense_id"?: string,"expires_at"?: string,"group_id"?: string,"id"?: string,"member_id"?: string,"revoked_at"?: string | null,"token_hash"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "expense_share_links_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "expense_share_links_expense"
      columns: ["expense_id","group_id"]
isOneToOne: false
      referencedRelation: "expenses"
      referencedColumns: ["id","group_id"]
    },{
      foreignKeyName: "expense_share_links_member"
      columns: ["member_id","group_id"]
isOneToOne: false
      referencedRelation: "group_members"
      referencedColumns: ["id","group_id"]
    }
                  ]
                },"expense_versions": {
                  Row: {
                    "change_note": string | null,"created_at": string,"created_by": string | null,"creation_request_id": string | null,"decided_at": string | null,"decided_by": string | null,"expense_id": string,"expense_snapshot": NonNullable<Json>,"group_id": string,"id": string,"origin": string,"status": string,"version_number": number
                  }
                  ComputedFields: never
                  Insert: {
                    "change_note"?: string | null,"created_at"?: string,"created_by"?: string | null,"creation_request_id"?: string | null,"decided_at"?: string | null,"decided_by"?: string | null,"expense_id": string,"expense_snapshot": NonNullable<Json>,"group_id": string,"id"?: string,"origin": string,"status": string,"version_number": number
                  }
                  Update: {
                    "change_note"?: string | null,"created_at"?: string,"created_by"?: string | null,"creation_request_id"?: string | null,"decided_at"?: string | null,"decided_by"?: string | null,"expense_id"?: string,"expense_snapshot"?: NonNullable<Json>,"group_id"?: string,"id"?: string,"origin"?: string,"status"?: string,"version_number"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "expense_versions_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "expense_versions_decided_by_fkey"
      columns: ["decided_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "expense_versions_expense"
      columns: ["expense_id","group_id"]
isOneToOne: false
      referencedRelation: "expenses"
      referencedColumns: ["id","group_id"]
    }
                  ]
                },"expenses": {
                  Row: {
                    "approved_version": number | null,"category": string,"created_at": string,"created_by": string | null,"creation_request_id": string | null,"description": string | null,"expense_date": string,"group_id": string,"id": string,"latest_version": number,"paid_by": string,"split_type": string,"status": string,"title": string,"total_amount_paise": number,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "approved_version"?: number | null,"category": string,"created_at"?: string,"created_by"?: string | null,"creation_request_id"?: string | null,"description"?: string | null,"expense_date": string,"group_id": string,"id"?: string,"latest_version"?: number,"paid_by": string,"split_type": string,"status"?: string,"title": string,"total_amount_paise": number,"updated_at"?: string
                  }
                  Update: {
                    "approved_version"?: number | null,"category"?: string,"created_at"?: string,"created_by"?: string | null,"creation_request_id"?: string | null,"description"?: string | null,"expense_date"?: string,"group_id"?: string,"id"?: string,"latest_version"?: number,"paid_by"?: string,"split_type"?: string,"status"?: string,"title"?: string,"total_amount_paise"?: number,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "expenses_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "expenses_group_id_fkey"
      columns: ["group_id"]
isOneToOne: false
      referencedRelation: "groups"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "expenses_payer_in_group"
      columns: ["paid_by","group_id"]
isOneToOne: false
      referencedRelation: "group_members"
      referencedColumns: ["id","group_id"]
    }
                  ]
                },"group_activity": {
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
                    "account_deleted_at": string | null,"added_at": string,"added_by": string | null,"group_id": string,"id": string,"invite_expires_at": string | null,"invite_token_hash": string | null,"invited_name": string | null,"joined_at": string | null,"left_at": string | null,"phone": string | null,"removed_by": string | null,"role": string,"status": string,"user_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "account_deleted_at"?: string | null,"added_at"?: string,"added_by"?: string | null,"group_id": string,"id"?: string,"invite_expires_at"?: string | null,"invite_token_hash"?: string | null,"invited_name"?: string | null,"joined_at"?: string | null,"left_at"?: string | null,"phone"?: string | null,"removed_by"?: string | null,"role"?: string,"status"?: string,"user_id"?: string | null
                  }
                  Update: {
                    "account_deleted_at"?: string | null,"added_at"?: string,"added_by"?: string | null,"group_id"?: string,"id"?: string,"invite_expires_at"?: string | null,"invite_token_hash"?: string | null,"invited_name"?: string | null,"joined_at"?: string | null,"left_at"?: string | null,"phone"?: string | null,"removed_by"?: string | null,"role"?: string,"status"?: string,"user_id"?: string | null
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
                },"inbox_transactions": {
                  Row: {
                    "amount_paise": number,"classified_at": string | null,"counterparty": string | null,"counterparty_key": string | null,"created_at": string,"creation_request_id": string | null,"description": string | null,"direction": string,"expense_id": string | null,"id": string,"ignored_reason": string | null,"import_id": string | null,"line": number | null,"occurred_on": string,"personal_expense_id": string | null,"possible_duplicate_of": string | null,"reference": string | null,"reference_key": string | null,"source": string,"status": string,"updated_at": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_paise": number,"classified_at"?: string | null,"counterparty"?: string | null,"counterparty_key"?: never,"created_at"?: string,"creation_request_id"?: string | null,"description"?: string | null,"direction": string,"expense_id"?: string | null,"id"?: string,"ignored_reason"?: string | null,"import_id"?: string | null,"line"?: number | null,"occurred_on": string,"personal_expense_id"?: string | null,"possible_duplicate_of"?: string | null,"reference"?: string | null,"reference_key"?: never,"source": string,"status"?: string,"updated_at"?: string,"user_id": string
                  }
                  Update: {
                    "amount_paise"?: number,"classified_at"?: string | null,"counterparty"?: string | null,"counterparty_key"?: never,"created_at"?: string,"creation_request_id"?: string | null,"description"?: string | null,"direction"?: string,"expense_id"?: string | null,"id"?: string,"ignored_reason"?: string | null,"import_id"?: string | null,"line"?: number | null,"occurred_on"?: string,"personal_expense_id"?: string | null,"possible_duplicate_of"?: string | null,"reference"?: string | null,"reference_key"?: never,"source"?: string,"status"?: string,"updated_at"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "inbox_transactions_expense_id_fkey"
      columns: ["expense_id"]
isOneToOne: false
      referencedRelation: "expenses"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "inbox_transactions_import"
      columns: ["import_id","user_id"]
isOneToOne: false
      referencedRelation: "statement_imports"
      referencedColumns: ["id","user_id"]
    },{
      foreignKeyName: "inbox_transactions_personal_expense"
      columns: ["personal_expense_id","user_id"]
isOneToOne: false
      referencedRelation: "personal_expenses"
      referencedColumns: ["id","user_id"]
    },{
      foreignKeyName: "inbox_transactions_possible_duplicate_of_fkey"
      columns: ["possible_duplicate_of"]
isOneToOne: false
      referencedRelation: "inbox_transactions"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "inbox_transactions_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"journal_entries": {
                  Row: {
                    "description": string,"entry_date": string,"expense_id": string | null,"group_id": string,"id": number,"kind": string,"posted_at": string,"posted_by": string | null,"refund_id": string | null,"reverses_entry_id": number | null,"settlement_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "description": string,"entry_date": string,"expense_id"?: string | null,"group_id": string,"id"?: never,"kind": string,"posted_at"?: string,"posted_by"?: string | null,"refund_id"?: string | null,"reverses_entry_id"?: number | null,"settlement_id"?: string | null
                  }
                  Update: {
                    "description"?: string,"entry_date"?: string,"expense_id"?: string | null,"group_id"?: string,"id"?: never,"kind"?: string,"posted_at"?: string,"posted_by"?: string | null,"refund_id"?: string | null,"reverses_entry_id"?: number | null,"settlement_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "journal_entries_expense"
      columns: ["expense_id","group_id"]
isOneToOne: false
      referencedRelation: "expenses"
      referencedColumns: ["id","group_id"]
    },{
      foreignKeyName: "journal_entries_group_id_fkey"
      columns: ["group_id"]
isOneToOne: false
      referencedRelation: "groups"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "journal_entries_posted_by_fkey"
      columns: ["posted_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "journal_entries_refund"
      columns: ["refund_id","group_id"]
isOneToOne: false
      referencedRelation: "expense_refunds"
      referencedColumns: ["id","group_id"]
    },{
      foreignKeyName: "journal_entries_reverses"
      columns: ["reverses_entry_id","group_id"]
isOneToOne: false
      referencedRelation: "journal_entries"
      referencedColumns: ["id","group_id"]
    },{
      foreignKeyName: "journal_entries_settlement"
      columns: ["settlement_id","group_id"]
isOneToOne: false
      referencedRelation: "settlements"
      referencedColumns: ["id","group_id"]
    }
                  ]
                },"merchant_category_rules": {
                  Row: {
                    "category": string,"id": number,"kind": string,"pattern": string
                  }
                  ComputedFields: never
                  Insert: {
                    "category": string,"id"?: never,"kind": string,"pattern": string
                  }
                  Update: {
                    "category"?: string,"id"?: never,"kind"?: string,"pattern"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "merchant_category_rules_category_fkey"
      columns: ["category"]
isOneToOne: false
      referencedRelation: "personal_categories"
      referencedColumns: ["id"]
    }
                  ]
                },"money_settings": {
                  Row: {
                    "alert_below_paise": number | null,"created_at": string,"month_start_day": number,"monthly_income_paise": number | null,"reserve_amount_paise": number | null,"reserve_kind": string,"reserve_percent": number | null,"savings_target_paise": number,"updated_at": string,"user_id": string,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                    "alert_below_paise"?: number | null,"created_at"?: string,"month_start_day"?: number,"monthly_income_paise"?: number | null,"reserve_amount_paise"?: number | null,"reserve_kind": string,"reserve_percent"?: number | null,"savings_target_paise": number,"updated_at"?: string,"user_id": string,"version"?: number
                  }
                  Update: {
                    "alert_below_paise"?: number | null,"created_at"?: string,"month_start_day"?: number,"monthly_income_paise"?: number | null,"reserve_amount_paise"?: number | null,"reserve_kind"?: string,"reserve_percent"?: number | null,"savings_target_paise"?: number,"updated_at"?: string,"user_id"?: string,"version"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "money_settings_user_id_fkey"
      columns: ["user_id"]
isOneToOne: true
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"notification_preferences": {
                  Row: {
                    "enabled": boolean,"kind": string,"push": boolean,"updated_at": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "enabled"?: boolean,"kind": string,"push"?: boolean,"updated_at"?: string,"user_id": string
                  }
                  Update: {
                    "enabled"?: boolean,"kind"?: string,"push"?: boolean,"updated_at"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "notification_preferences_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"notifications": {
                  Row: {
                    "actor_id": string | null,"created_at": string,"data": NonNullable<Json>,"dedupe_key": string | null,"group_id": string | null,"id": string,"kind": string,"link": string,"push_attempts": number,"push_status": string | null,"pushed_at": string | null,"read_at": string | null,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_id"?: string | null,"created_at"?: string,"data"?: NonNullable<Json>,"dedupe_key"?: string | null,"group_id"?: string | null,"id"?: string,"kind": string,"link": string,"push_attempts"?: number,"push_status"?: string | null,"pushed_at"?: string | null,"read_at"?: string | null,"user_id": string
                  }
                  Update: {
                    "actor_id"?: string | null,"created_at"?: string,"data"?: NonNullable<Json>,"dedupe_key"?: string | null,"group_id"?: string | null,"id"?: string,"kind"?: string,"link"?: string,"push_attempts"?: number,"push_status"?: string | null,"pushed_at"?: string | null,"read_at"?: string | null,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "notifications_actor_id_fkey"
      columns: ["actor_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "notifications_group_id_fkey"
      columns: ["group_id"]
isOneToOne: false
      referencedRelation: "groups"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "notifications_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"personal_categories": {
                  Row: {
                    "archived_at": string | null,"created_at": string,"emoji": string,"id": string,"name": string,"position": number | null,"user_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "archived_at"?: string | null,"created_at"?: string,"emoji": string,"id": string,"name": string,"position"?: number | null,"user_id"?: string | null
                  }
                  Update: {
                    "archived_at"?: string | null,"created_at"?: string,"emoji"?: string,"id"?: string,"name"?: string,"position"?: number | null,"user_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "personal_categories_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"personal_expense_versions": {
                  Row: {
                    "amount_paise": number,"category": string,"change": string,"created_at": string,"description": string | null,"expense_date": string,"expense_id": string,"merchant": string | null,"payment_method": string | null,"status": string,"title": string,"user_id": string,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_paise": number,"category": string,"change": string,"created_at"?: string,"description"?: string | null,"expense_date": string,"expense_id": string,"merchant"?: string | null,"payment_method"?: string | null,"status": string,"title": string,"user_id": string,"version": number
                  }
                  Update: {
                    "amount_paise"?: number,"category"?: string,"change"?: string,"created_at"?: string,"description"?: string | null,"expense_date"?: string,"expense_id"?: string,"merchant"?: string | null,"payment_method"?: string | null,"status"?: string,"title"?: string,"user_id"?: string,"version"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "personal_expense_versions_category_fkey"
      columns: ["category"]
isOneToOne: false
      referencedRelation: "personal_categories"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "personal_expense_versions_expense"
      columns: ["expense_id","user_id"]
isOneToOne: false
      referencedRelation: "personal_expenses"
      referencedColumns: ["id","user_id"]
    }
                  ]
                },"personal_expenses": {
                  Row: {
                    "amount_paise": number,"category": string,"created_at": string,"creation_request_id": string | null,"deleted_at": string | null,"description": string | null,"expense_date": string,"id": string,"merchant": string | null,"payment_method": string | null,"status": string,"title": string,"updated_at": string,"user_id": string,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_paise": number,"category": string,"created_at"?: string,"creation_request_id"?: string | null,"deleted_at"?: string | null,"description"?: string | null,"expense_date": string,"id"?: string,"merchant"?: string | null,"payment_method"?: string | null,"status"?: string,"title": string,"updated_at"?: string,"user_id": string,"version"?: number
                  }
                  Update: {
                    "amount_paise"?: number,"category"?: string,"created_at"?: string,"creation_request_id"?: string | null,"deleted_at"?: string | null,"description"?: string | null,"expense_date"?: string,"id"?: string,"merchant"?: string | null,"payment_method"?: string | null,"status"?: string,"title"?: string,"updated_at"?: string,"user_id"?: string,"version"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "personal_expenses_category"
      columns: ["category"]
isOneToOne: false
      referencedRelation: "personal_categories"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "personal_expenses_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"personal_journal_entries": {
                  Row: {
                    "description": string,"entry_date": string,"id": number,"kind": string,"personal_expense_id": string,"posted_at": string,"reverses_entry_id": number | null,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "description": string,"entry_date": string,"id"?: never,"kind": string,"personal_expense_id": string,"posted_at"?: string,"reverses_entry_id"?: number | null,"user_id": string
                  }
                  Update: {
                    "description"?: string,"entry_date"?: string,"id"?: never,"kind"?: string,"personal_expense_id"?: string,"posted_at"?: string,"reverses_entry_id"?: number | null,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "personal_journal_entries_expense"
      columns: ["personal_expense_id","user_id"]
isOneToOne: false
      referencedRelation: "personal_expenses"
      referencedColumns: ["id","user_id"]
    },{
      foreignKeyName: "personal_journal_entries_reverses"
      columns: ["reverses_entry_id","user_id"]
isOneToOne: false
      referencedRelation: "personal_journal_entries"
      referencedColumns: ["id","user_id"]
    },{
      foreignKeyName: "personal_journal_entries_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"personal_merchant_rules": {
                  Row: {
                    "category": string,"created_at": string,"id": string,"merchant": string,"merchant_key": string,"origin": string,"updated_at": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "category": string,"created_at"?: string,"id"?: string,"merchant": string,"merchant_key": string,"origin": string,"updated_at"?: string,"user_id": string
                  }
                  Update: {
                    "category"?: string,"created_at"?: string,"id"?: string,"merchant"?: string,"merchant_key"?: string,"origin"?: string,"updated_at"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "personal_merchant_rules_category_fkey"
      columns: ["category"]
isOneToOne: false
      referencedRelation: "personal_categories"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "personal_merchant_rules_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"personal_postings": {
                  Row: {
                    "account": string,"amount_paise": number,"entry_id": number,"id": number,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "account": string,"amount_paise": number,"entry_id": number,"id"?: never,"user_id": string
                  }
                  Update: {
                    "account"?: string,"amount_paise"?: number,"entry_id"?: number,"id"?: never,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "personal_postings_entry"
      columns: ["entry_id","user_id"]
isOneToOne: false
      referencedRelation: "personal_journal_entries"
      referencedColumns: ["id","user_id"]
    }
                  ]
                },"postings": {
                  Row: {
                    "account_id": string,"amount_paise": number,"entry_id": number,"group_id": string,"id": number,"kind": string
                  }
                  ComputedFields: never
                  Insert: {
                    "account_id": string,"amount_paise": number,"entry_id": number,"group_id": string,"id"?: never,"kind": string
                  }
                  Update: {
                    "account_id"?: string,"amount_paise"?: number,"entry_id"?: number,"group_id"?: string,"id"?: never,"kind"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "postings_account"
      columns: ["account_id","group_id"]
isOneToOne: false
      referencedRelation: "accounts"
      referencedColumns: ["id","group_id"]
    },{
      foreignKeyName: "postings_entry"
      columns: ["entry_id","group_id"]
isOneToOne: false
      referencedRelation: "journal_entries"
      referencedColumns: ["id","group_id"]
    }
                  ]
                },"profiles": {
                  Row: {
                    "auth_provider": string,"avatar_emoji": string | null,"avatar_url": string | null,"created_at": string,"email": string | null,"full_name": string | null,"id": string,"onboarding_completed": boolean,"phone_number": string | null,"updated_at": string,"upi_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "auth_provider": string,"avatar_emoji"?: string | null,"avatar_url"?: string | null,"created_at"?: string,"email"?: string | null,"full_name"?: string | null,"id": string,"onboarding_completed"?: boolean,"phone_number"?: string | null,"updated_at"?: string,"upi_id"?: string | null
                  }
                  Update: {
                    "auth_provider"?: string,"avatar_emoji"?: string | null,"avatar_url"?: string | null,"created_at"?: string,"email"?: string | null,"full_name"?: string | null,"id"?: string,"onboarding_completed"?: boolean,"phone_number"?: string | null,"updated_at"?: string,"upi_id"?: string | null
                  }
                  Relationships: [
                    
                  ]
                },"push_tokens": {
                  Row: {
                    "created_at": string,"id": string,"label": string | null,"last_seen_at": string,"token": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id"?: string,"label"?: string | null,"last_seen_at"?: string,"token": string,"user_id": string
                  }
                  Update: {
                    "created_at"?: string,"id"?: string,"label"?: string | null,"last_seen_at"?: string,"token"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "push_tokens_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"receipt_charges": {
                  Row: {
                    "amount_minor": number | null,"id": string,"included": boolean,"kind": string,"label": string,"position": number,"receipt_id": string,"uncertain": boolean
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_minor"?: number | null,"id"?: string,"included"?: boolean,"kind": string,"label"?: string,"position": number,"receipt_id": string,"uncertain"?: boolean
                  }
                  Update: {
                    "amount_minor"?: number | null,"id"?: string,"included"?: boolean,"kind"?: string,"label"?: string,"position"?: number,"receipt_id"?: string,"uncertain"?: boolean
                  }
                  Relationships: [
                    {
      foreignKeyName: "receipt_charges_receipt_id_fkey"
      columns: ["receipt_id"]
isOneToOne: false
      referencedRelation: "receipts"
      referencedColumns: ["id"]
    }
                  ]
                },"receipt_items": {
                  Row: {
                    "id": string,"line_total_minor": number | null,"name": string,"position": number,"quantity": number | null,"receipt_id": string,"uncertain": boolean,"unit_price_minor": number | null
                  }
                  ComputedFields: never
                  Insert: {
                    "id"?: string,"line_total_minor"?: number | null,"name"?: string,"position": number,"quantity"?: number | null,"receipt_id": string,"uncertain"?: boolean,"unit_price_minor"?: number | null
                  }
                  Update: {
                    "id"?: string,"line_total_minor"?: number | null,"name"?: string,"position"?: number,"quantity"?: number | null,"receipt_id"?: string,"uncertain"?: boolean,"unit_price_minor"?: number | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "receipt_items_receipt_id_fkey"
      columns: ["receipt_id"]
isOneToOne: false
      referencedRelation: "receipts"
      referencedColumns: ["id"]
    }
                  ]
                },"receipts": {
                  Row: {
                    "confirmed_at": string | null,"created_at": string,"creation_request_id": string,"currency": string | null,"expense_id": string | null,"extraction": Json | null,"id": string,"image_bytes": number | null,"image_path": string | null,"image_type": string | null,"merchant": string | null,"payment_method": string | null,"personal_expense_id": string | null,"receipt_date": string | null,"receipt_number": string | null,"round_off_minor": number | null,"status": string,"subtotal_minor": number | null,"total_minor": number | null,"uncertain_fields": (string)[],"updated_at": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "confirmed_at"?: string | null,"created_at"?: string,"creation_request_id": string,"currency"?: string | null,"expense_id"?: string | null,"extraction"?: Json | null,"id"?: string,"image_bytes"?: number | null,"image_path"?: string | null,"image_type"?: string | null,"merchant"?: string | null,"payment_method"?: string | null,"personal_expense_id"?: string | null,"receipt_date"?: string | null,"receipt_number"?: string | null,"round_off_minor"?: number | null,"status"?: string,"subtotal_minor"?: number | null,"total_minor"?: number | null,"uncertain_fields"?: (string)[],"updated_at"?: string,"user_id": string
                  }
                  Update: {
                    "confirmed_at"?: string | null,"created_at"?: string,"creation_request_id"?: string,"currency"?: string | null,"expense_id"?: string | null,"extraction"?: Json | null,"id"?: string,"image_bytes"?: number | null,"image_path"?: string | null,"image_type"?: string | null,"merchant"?: string | null,"payment_method"?: string | null,"personal_expense_id"?: string | null,"receipt_date"?: string | null,"receipt_number"?: string | null,"round_off_minor"?: number | null,"status"?: string,"subtotal_minor"?: number | null,"total_minor"?: number | null,"uncertain_fields"?: (string)[],"updated_at"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "receipts_expense"
      columns: ["expense_id"]
isOneToOne: true
      referencedRelation: "expenses"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "receipts_personal_expense"
      columns: ["personal_expense_id","user_id"]
isOneToOne: false
      referencedRelation: "personal_expenses"
      referencedColumns: ["id","user_id"]
    },{
      foreignKeyName: "receipts_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"recurring_bill_payments": {
                  Row: {
                    "amount_paise": number,"bill_id": string,"created_at": string,"creation_request_id": string,"due_on": string,"id": string,"paid_on": string,"personal_expense_id": string | null,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_paise": number,"bill_id": string,"created_at"?: string,"creation_request_id": string,"due_on": string,"id"?: string,"paid_on": string,"personal_expense_id"?: string | null,"user_id": string
                  }
                  Update: {
                    "amount_paise"?: number,"bill_id"?: string,"created_at"?: string,"creation_request_id"?: string,"due_on"?: string,"id"?: string,"paid_on"?: string,"personal_expense_id"?: string | null,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "recurring_bill_payments_bill_id_fkey"
      columns: ["bill_id"]
isOneToOne: false
      referencedRelation: "recurring_bills"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "recurring_bill_payments_personal_expense_id_fkey"
      columns: ["personal_expense_id"]
isOneToOne: false
      referencedRelation: "personal_expenses"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "recurring_bill_payments_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"recurring_bills": {
                  Row: {
                    "amount_paise": number,"category": string,"created_at": string,"creation_request_id": string,"first_due": string,"frequency": string,"id": string,"name": string,"paid_through": string | null,"updated_at": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_paise": number,"category": string,"created_at"?: string,"creation_request_id": string,"first_due": string,"frequency": string,"id"?: string,"name": string,"paid_through"?: string | null,"updated_at"?: string,"user_id": string
                  }
                  Update: {
                    "amount_paise"?: number,"category"?: string,"created_at"?: string,"creation_request_id"?: string,"first_due"?: string,"frequency"?: string,"id"?: string,"name"?: string,"paid_through"?: string | null,"updated_at"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "recurring_bills_category_fkey"
      columns: ["category"]
isOneToOne: false
      referencedRelation: "personal_categories"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "recurring_bills_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"savings_moves": {
                  Row: {
                    "amount_paise": number,"created_at": string,"creation_request_id": string,"id": string,"kind": string,"moved_on": string,"note": string | null,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_paise": number,"created_at"?: string,"creation_request_id": string,"id"?: string,"kind": string,"moved_on": string,"note"?: string | null,"user_id": string
                  }
                  Update: {
                    "amount_paise"?: number,"created_at"?: string,"creation_request_id"?: string,"id"?: string,"kind"?: string,"moved_on"?: string,"note"?: string | null,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "savings_moves_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"settlement_round_balances": {
                  Row: {
                    "balance_paise": number,"group_id": string,"member_id": string,"round_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "balance_paise": number,"group_id": string,"member_id": string,"round_id": string
                  }
                  Update: {
                    "balance_paise"?: number,"group_id"?: string,"member_id"?: string,"round_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "settlement_round_balances_member"
      columns: ["member_id","group_id"]
isOneToOne: false
      referencedRelation: "group_members"
      referencedColumns: ["id","group_id"]
    },{
      foreignKeyName: "settlement_round_balances_round"
      columns: ["round_id","group_id"]
isOneToOne: false
      referencedRelation: "settlement_rounds"
      referencedColumns: ["id","group_id"]
    }
                  ]
                },"settlement_round_transfers": {
                  Row: {
                    "amount_paise": number,"carried_forward_paise": number | null,"from_member_id": string,"group_id": string,"id": string,"position": number,"round_id": string,"to_member_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_paise": number,"carried_forward_paise"?: number | null,"from_member_id": string,"group_id": string,"id"?: string,"position": number,"round_id": string,"to_member_id": string
                  }
                  Update: {
                    "amount_paise"?: number,"carried_forward_paise"?: number | null,"from_member_id"?: string,"group_id"?: string,"id"?: string,"position"?: number,"round_id"?: string,"to_member_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "settlement_round_transfers_from"
      columns: ["from_member_id","group_id"]
isOneToOne: false
      referencedRelation: "group_members"
      referencedColumns: ["id","group_id"]
    },{
      foreignKeyName: "settlement_round_transfers_round"
      columns: ["round_id","group_id"]
isOneToOne: false
      referencedRelation: "settlement_rounds"
      referencedColumns: ["id","group_id"]
    },{
      foreignKeyName: "settlement_round_transfers_to"
      columns: ["to_member_id","group_id"]
isOneToOne: false
      referencedRelation: "group_members"
      referencedColumns: ["id","group_id"]
    }
                  ]
                },"settlement_rounds": {
                  Row: {
                    "as_of_entry_id": number,"closed_at": string | null,"closed_by": string | null,"creation_request_id": string | null,"finalized_at": string,"finalized_by": string | null,"group_id": string,"id": string,"number": number,"status": string
                  }
                  ComputedFields: never
                  Insert: {
                    "as_of_entry_id": number,"closed_at"?: string | null,"closed_by"?: string | null,"creation_request_id"?: string | null,"finalized_at"?: string,"finalized_by"?: string | null,"group_id": string,"id"?: string,"number": number,"status": string
                  }
                  Update: {
                    "as_of_entry_id"?: number,"closed_at"?: string | null,"closed_by"?: string | null,"creation_request_id"?: string | null,"finalized_at"?: string,"finalized_by"?: string | null,"group_id"?: string,"id"?: string,"number"?: number,"status"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "settlement_rounds_as_of"
      columns: ["as_of_entry_id","group_id"]
isOneToOne: false
      referencedRelation: "journal_entries"
      referencedColumns: ["id","group_id"]
    },{
      foreignKeyName: "settlement_rounds_closed_by_fkey"
      columns: ["closed_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "settlement_rounds_finalized_by_fkey"
      columns: ["finalized_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "settlement_rounds_group_id_fkey"
      columns: ["group_id"]
isOneToOne: false
      referencedRelation: "groups"
      referencedColumns: ["id"]
    }
                  ]
                },"settlements": {
                  Row: {
                    "amount_paise": number,"created_at": string,"creation_request_id": string | null,"from_member_id": string,"group_id": string,"id": string,"method": string,"note": string | null,"recorded_by": string | null,"resolved_at": string | null,"resolved_by": string | null,"round_transfer_id": string | null,"settled_on": string,"status": string,"to_member_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_paise": number,"created_at"?: string,"creation_request_id"?: string | null,"from_member_id": string,"group_id": string,"id"?: string,"method"?: string,"note"?: string | null,"recorded_by"?: string | null,"resolved_at"?: string | null,"resolved_by"?: string | null,"round_transfer_id"?: string | null,"settled_on": string,"status": string,"to_member_id": string
                  }
                  Update: {
                    "amount_paise"?: number,"created_at"?: string,"creation_request_id"?: string | null,"from_member_id"?: string,"group_id"?: string,"id"?: string,"method"?: string,"note"?: string | null,"recorded_by"?: string | null,"resolved_at"?: string | null,"resolved_by"?: string | null,"round_transfer_id"?: string | null,"settled_on"?: string,"status"?: string,"to_member_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "settlements_from_in_group"
      columns: ["from_member_id","group_id"]
isOneToOne: false
      referencedRelation: "group_members"
      referencedColumns: ["id","group_id"]
    },{
      foreignKeyName: "settlements_group_id_fkey"
      columns: ["group_id"]
isOneToOne: false
      referencedRelation: "groups"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "settlements_recorded_by_fkey"
      columns: ["recorded_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "settlements_resolved_by_fkey"
      columns: ["resolved_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "settlements_round_transfer"
      columns: ["round_transfer_id"]
isOneToOne: false
      referencedRelation: "settlement_round_transfers"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "settlements_to_in_group"
      columns: ["to_member_id","group_id"]
isOneToOne: false
      referencedRelation: "group_members"
      referencedColumns: ["id","group_id"]
    }
                  ]
                },"statement_imports": {
                  Row: {
                    "account_label": string | null,"added_count": number,"consented_at": string,"created_at": string,"creation_request_id": string,"file_name": string,"flagged_count": number,"format": string,"id": string,"row_count": number,"skipped_count": number,"skipped_lines": (number)[],"source": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "account_label"?: string | null,"added_count": number,"consented_at": string,"created_at"?: string,"creation_request_id": string,"file_name": string,"flagged_count": number,"format": string,"id"?: string,"row_count": number,"skipped_count": number,"skipped_lines"?: (number)[],"source"?: string,"user_id": string
                  }
                  Update: {
                    "account_label"?: string | null,"added_count"?: number,"consented_at"?: string,"created_at"?: string,"creation_request_id"?: string,"file_name"?: string,"flagged_count"?: number,"format"?: string,"id"?: string,"row_count"?: number,"skipped_count"?: number,"skipped_lines"?: (number)[],"source"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "statement_imports_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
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
"account_deletion_blockers":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"account_deletion_blockers_for":
{ Args: { "p_user": string }; Returns: Json
                           },
"add_group_member_by_phone":
{ Args: { "p_group_id": string,"p_name"?: string,"p_phone": string }; Returns: {
              "invite_expires_at": string,"invite_token": string,"member_id": string,"member_status": string
            }[]
                           },
"add_group_member_by_user":
{ Args: { "p_group_id": string,"p_user_id": string }; Returns: string
                           },
"add_inbox_transaction":
{ Args: { "p_amount_paise": number,"p_counterparty": string,"p_description"?: string,"p_direction": string,"p_occurred_on": string,"p_reference"?: string,"p_request_id": string }; Returns: Json
                           },
"cancel_settlement":
{ Args: { "p_settlement_id": string }; Returns: undefined
                           },
"carry_forward_settlement_round":
{ Args: { "p_round_id": string }; Returns: undefined
                           },
"claim_push_notifications":
{ Args: { "p_ids": (string)[],"p_limit"?: number }; Returns: Json
                           },
"classify_inbox_transactions":
{ Args: { "p_action": string,"p_ids": (string)[] }; Returns: number
                           },
"confirm_expense_for_member":
{ Args: { "p_expense_id": string,"p_member_id": string,"p_version": number }; Returns: string
                           },
"confirm_settlement":
{ Args: { "p_settlement_id": string }; Returns: undefined
                           },
"create_expense_share_link":
{ Args: { "p_expense_id": string,"p_member_id": string }; Returns: Json
                           },
"create_group":
{ Args: { "p_description"?: string,"p_emoji": string,"p_name": string,"p_request_id": string,"p_theme": string }; Returns: string
                           },
"create_group_invite_link":
{ Args: { "p_group_id": string,"p_reset"?: boolean }; Returns: {
              "expires_at": string,"token": string
            }[]
                           },
"create_receipt":
{ Args: { "p_bill": Json,"p_extraction": Json,"p_photo_bytes": number,"p_photo_type": string,"p_request_id": string }; Returns: Json
                           },
"decline_settlement":
{ Args: { "p_settlement_id": string }; Returns: undefined
                           },
"delete_budget":
{ Args: { "p_budget_id": string }; Returns: undefined
                           },
"delete_group":
{ Args: { "p_group_id": string }; Returns: undefined
                           },
"delete_inbox_transaction":
{ Args: { "p_transaction_id": string }; Returns: undefined
                           },
"delete_merchant_rule":
{ Args: { "p_rule_id": string }; Returns: undefined
                           },
"delete_personal_category":
{ Args: { "p_category_id": string }; Returns: undefined
                           },
"delete_personal_expense":
{ Args: { "p_expense_id": string }; Returns: undefined
                           },
"delete_receipt":
{ Args: { "p_receipt_id": string }; Returns: undefined
                           },
"delete_recurring_bill":
{ Args: { "p_bill_id": string }; Returns: undefined
                           },
"delete_savings_move":
{ Args: { "p_move_id": string }; Returns: undefined
                           },
"delete_statement_import":
{ Args: { "p_import_id": string }; Returns: Json
                           },
"disable_group_invite_link":
{ Args: { "p_group_id": string }; Returns: undefined
                           },
"export_my_data":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"finish_push_notifications":
{ Args: { "p_dead_tokens"?: (string)[],"p_results": Json }; Returns: undefined
                           },
"get_expense_details":
{ Args: { "p_expense_id": string }; Returns: Json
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
"get_group_ledger":
{ Args: { "p_group_id": string }; Returns: Json
                           },
"get_group_members":
{ Args: { "p_group_id": string }; Returns: {
              "added_at": string,"added_by": string,"added_by_name": string,"avatar_emoji": string,"avatar_url": string,"full_name": string,"invite_expires_at": string,"joined_at": string,"left_at": string,"member_id": string,"phone": string,"phone_last4": string,"role": string,"status": string,"user_id": string
            }[]
                           },
"get_inbox":
{ Args: { "p_limit"?: number,"p_view"?: string }; Returns: Json
                           },
"get_inbox_transaction":
{ Args: { "p_transaction_id": string }; Returns: Json
                           },
"get_insights":
{ Args: { "p_from": string,"p_to": string,"p_today"?: string }; Returns: Json
                           },
"get_money_overview":
{ Args: { "p_today"?: string }; Returns: Json
                           },
"get_notification_preferences":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"get_notifications":
{ Args: { "p_before"?: string,"p_limit"?: number,"p_unread_only"?: boolean }; Returns: Json
                           },
"get_personal_ledger":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"get_settlement_rounds":
{ Args: { "p_group_id": string }; Returns: Json
                           },
"get_settlement_snapshot":
{ Args: { "p_group_id": string,"p_request_id"?: string,"p_user_id"?: string }; Returns: Json
                           },
"get_shared_expense":
{ Args: { "p_token": string }; Returns: Json
                           },
"get_statement_imports":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"import_statement":
{ Args: { "p_account_label": string,"p_consent": boolean,"p_file_name": string,"p_format": string,"p_request_id": string,"p_rows": Json }; Returns: Json
                           },
"leave_group":
{ Args: { "p_group_id": string }; Returns: undefined
                           },
"link_inbox_transaction":
{ Args: { "p_expense_id": string,"p_kind": string,"p_transaction_id": string }; Returns: undefined
                           },
"list_my_expense_reviews":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"list_my_group_balances":
{ Args: Record<PropertyKey, never>; Returns: {
              "avatar_emoji": string,"avatar_url": string,"balance_paise": number,"group_id": string,"member_id": string,"name": string,"status": string,"user_id": string
            }[]
                           },
"list_my_groups":
{ Args: Record<PropertyKey, never>; Returns: {
              "archived_at": string,"can_add_members": boolean,"created_at": string,"created_by": string,"description": string,"emoji": string,"id": string,"joined_at": string,"last_activity": Json,"member_count": number,"members_can_add": boolean,"my_balance_paise": number,"my_paid_paise": number,"my_role": string,"name": string,"pending_count": number,"status": string,"theme": string,"total_spent_paise": number,"updated_at": string
            }[]
                           },
"list_my_round_transfers":
{ Args: Record<PropertyKey, never>; Returns: {
              "amount_paise": number,"from_member_id": string,"group_id": string,"other_avatar_emoji": string,"other_avatar_url": string,"other_member_id": string,"other_name": string,"other_status": string,"other_user_id": string,"paid_paise": number,"pending_paise": number,"round_id": string,"round_number": number,"to_member_id": string,"to_upi_id": string,"transfer_id": string
            }[]
                           },
"mark_all_notifications_read":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"pay_recurring_bill":
{ Args: { "p_amount_paise": number,"p_bill_id": string,"p_due_on": string,"p_paid_on": string,"p_payment_method"?: string,"p_record": boolean,"p_request_id": string }; Returns: Json
                           },
"post_group_message":
{ Args: { "p_body": string,"p_group_id": string,"p_request_id"?: string }; Returns: number
                           },
"record_balance":
{ Args: { "p_as_of": string,"p_balance_paise": number,"p_request_id": string }; Returns: Json
                           },
"record_round_payment":
{ Args: { "p_amount_paise": number,"p_method": string,"p_note"?: string,"p_paid_on": string,"p_request_id": string,"p_transfer_id": string }; Returns: string
                           },
"record_settlement":
{ Args: { "p_amount_paise": number,"p_from_member": string,"p_group_id": string,"p_method"?: string,"p_note"?: string,"p_request_id": string,"p_settled_on": string,"p_to_member": string }; Returns: string
                           },
"register_push_token":
{ Args: { "p_label"?: string,"p_token": string }; Returns: undefined
                           },
"remove_all_push_devices":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"remove_group_member":
{ Args: { "p_member_id": string }; Returns: undefined
                           },
"remove_push_device":
{ Args: { "p_device_id": string }; Returns: undefined
                           },
"remove_receipt_photo":
{ Args: { "p_receipt_id": string }; Returns: undefined
                           },
"resend_group_invite":
{ Args: { "p_member_id": string }; Returns: {
              "invite_expires_at": string,"invite_token": string
            }[]
                           },
"respond_to_expense":
{ Args: { "p_decision": string,"p_expense_id": string,"p_note"?: string,"p_suggested_share_paise"?: number,"p_version": number }; Returns: string
                           },
"respond_to_shared_expense":
{ Args: { "p_decision": string,"p_note"?: string,"p_suggested_share_paise"?: number,"p_token": string,"p_version": number }; Returns: string
                           },
"revise_group_expense":
{ Args: { "p_base_version": number,"p_category": string,"p_change_note": string,"p_description": string,"p_expense_date": string,"p_expense_id": string,"p_items"?: Json,"p_paid_by": string,"p_participants": Json,"p_request_id": string,"p_split_type": string,"p_title": string,"p_total_paise": number,"p_user_id": string }; Returns: Json
                           },
"revise_receipt_split":
{ Args: { "p_base_version": number,"p_category": string,"p_change_note": string,"p_charges": Json,"p_description": string,"p_expense_date": string,"p_expense_id": string,"p_items": Json,"p_paid_by": string,"p_participants": Json,"p_request_id": string,"p_title": string,"p_user_id": string }; Returns: Json
                           },
"save_budget":
{ Args: { "p_amount_paise": number,"p_budget_id": string,"p_category": string,"p_ends_on"?: string,"p_name"?: string,"p_period": string,"p_starts_on"?: string }; Returns: string
                           },
"save_expense_refund":
{ Args: { "p_amount_paise": number,"p_expense_id": string,"p_group_id": string,"p_note": string,"p_received_by": string,"p_refund_date": string,"p_request_id": string,"p_shares": Json,"p_user_id": string }; Returns: string
                           },
"save_group_expense":
{ Args: { "p_category": string,"p_description": string,"p_expense_date": string,"p_group_id": string,"p_items"?: Json,"p_paid_by": string,"p_participants": Json,"p_request_id": string,"p_split_type": string,"p_title": string,"p_total_paise": number,"p_user_id": string }; Returns: string
                           },
"save_merchant_rule":
{ Args: { "p_category": string,"p_merchant": string }; Returns: string
                           },
"save_money_settings":
{ Args: { "p_alert_below_paise": number,"p_base_version": number,"p_month_start_day": number,"p_monthly_income_paise": number,"p_reserve_amount_paise": number,"p_reserve_kind": string,"p_reserve_percent": number,"p_savings_target_paise": number }; Returns: number
                           },
"save_notification_preference":
{ Args: { "p_enabled": boolean,"p_kind": string,"p_push": boolean }; Returns: undefined
                           },
"save_personal_category":
{ Args: { "p_category_id": string,"p_emoji": string,"p_name": string }; Returns: string
                           },
"save_personal_expense":
{ Args: { "p_amount_paise": number,"p_base_version": number,"p_category": string,"p_description": string,"p_expense_date": string,"p_expense_id": string,"p_merchant": string,"p_payment_method": string,"p_receipt_id"?: string,"p_request_id": string,"p_title": string }; Returns: Json
                           },
"save_personal_expense_from_inbox":
{ Args: { "p_amount_paise": number,"p_category": string,"p_description": string,"p_expense_date": string,"p_merchant": string,"p_payment_method": string,"p_receipt_id"?: string,"p_request_id": string,"p_title": string,"p_transaction_id": string }; Returns: Json
                           },
"save_receipt":
{ Args: { "p_bill": Json,"p_confirm": boolean,"p_receipt_id": string }; Returns: string
                           },
"save_receipt_split":
{ Args: { "p_category": string,"p_charges": Json,"p_description": string,"p_expense_date": string,"p_group_id": string,"p_items": Json,"p_paid_by": string,"p_participants": Json,"p_receipt_id": string,"p_request_id": string,"p_title": string,"p_user_id": string }; Returns: string
                           },
"save_recurring_bill":
{ Args: { "p_amount_paise": number,"p_bill_id": string,"p_category": string,"p_frequency": string,"p_name": string,"p_next_due": string,"p_request_id": string }; Returns: string
                           },
"save_savings_move":
{ Args: { "p_amount_paise": number,"p_kind": string,"p_moved_on": string,"p_note"?: string,"p_request_id": string }; Returns: string
                           },
"save_settlement_round":
{ Args: { "p_as_of_entry_id": number,"p_balances": Json,"p_carry_forward": boolean,"p_group_id": string,"p_request_id": string,"p_transfers": Json,"p_user_id": string }; Returns: string
                           },
"set_group_archived":
{ Args: { "p_archived": boolean,"p_group_id": string }; Returns: undefined
                           },
"set_group_member_role":
{ Args: { "p_member_id": string,"p_role": string }; Returns: undefined
                           },
"set_notifications_read":
{ Args: { "p_ids": (string)[],"p_read"?: boolean }; Returns: number
                           },
"suggest_group_members":
{ Args: { "p_group_id": string }; Returns: {
              "avatar_emoji": string,"avatar_url": string,"full_name": string,"phone_last4": string,"shared_groups": number,"user_id": string
            }[]
                           },
"suggest_personal_category":
{ Args: { "p_merchant": string,"p_title"?: string }; Returns: Json
                           },
"unlink_inbox_transaction":
{ Args: { "p_transaction_id": string }; Returns: undefined
                           },
"unregister_push_token":
{ Args: { "p_token": string }; Returns: undefined
                           },
"withdraw_expense_correction":
{ Args: { "p_expense_id": string,"p_version": number }; Returns: string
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
