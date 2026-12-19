//! Creator and optional GitHub co-author for a checklist card.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Attribution {
    pub name: String,
    pub github: Option<String>,
    pub email: Option<String>,
}

impl Attribution {
    pub fn validated(self) -> Result<Self, &'static str> {
        let name = self.name.trim().to_string();
        if name.is_empty() || name.chars().count() > 80 || name.chars().any(char::is_control) {
            return Err("Enter a creator name of up to 80 characters");
        }
        let clean = |value: Option<String>| value.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        let github = clean(self.github).map(|s| s.strip_prefix('@').unwrap_or(&s).to_string());
        if github.as_ref().is_some_and(|s| {
            s.is_empty() || s.len() > 39 || s.starts_with('-') || s.ends_with('-') || s.contains("--")
                || !s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
        }) {
            return Err("Enter a GitHub username");
        }
        let email = clean(self.email);
        if email.as_ref().is_some_and(|s| {
            github.is_none() || s.len() > 254 || !s.split_once('@').is_some_and(|(user, domain)| {
                !user.is_empty() && user.bytes().all(|c| c.is_ascii_alphanumeric() || b".+_-".contains(&c))
                    && domain.contains('.') && domain.split('.').all(|label| {
                        !label.is_empty() && label.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
                    })
            })
        }) {
            return Err("Enter a GitHub username and its commit email, or leave the email blank");
        }
        Ok(Self { name, github, email })
    }

    pub fn trailer(&self) -> Option<String> {
        Some(format!("Co-authored-by: {} <{}>", self.github.as_ref()?, self.email.as_ref()?))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn coauthor_trailer_requires_a_single_line_account_email() {
        let creator = Attribution {
            name: " Example User ".into(),
            github: Some("@example-user ".into()),
            email: Some("123+example-user@users.noreply.github.com".into()),
        };
        let valid = creator.clone().validated().unwrap();
        assert_eq!(valid.name, "Example User");
        assert_eq!(valid.trailer().as_deref(), Some("Co-authored-by: example-user <123+example-user@users.noreply.github.com>"));
        assert!(Attribution { email: None, ..creator.clone() }.validated().unwrap().trailer().is_none());
        assert!(Attribution { email: Some("x@example.com\nCo-authored-by: other <y@example.com>".into()), ..creator }.validated().is_err());
    }
}
