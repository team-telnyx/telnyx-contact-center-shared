variable "resource_group_name" {
  type = string
}

variable "location" {
  type = string
}

variable "deployment_name" {
  type = string
}

variable "key_vault_name" {
  type    = string
  default = null

  validation {
    condition     = var.key_vault_name == null ? true : can(regex("^[a-zA-Z][a-zA-Z0-9-]{1,22}[a-zA-Z0-9]$", var.key_vault_name)) && !strcontains(var.key_vault_name, "--")
    error_message = "Key Vault names must be 3–24 letters, digits or hyphens, start with a letter, end with a letter or digit and contain no consecutive hyphens."
  }
}

variable "tags" {
  type    = map(string)
  default = {}
}
