use std::cmp::Ordering;

/// Compares names the way people expect: ignoring case, and with numbers by
/// value, so `IMG_2` comes before `IMG_10`. Path separators sort first, which
/// keeps a folder next to its subfolders.
pub fn compare(a: &str, b: &str) -> Ordering {
    let (mut x, mut y) = (a, b);
    loop {
        let (Some(c), Some(d)) = (x.chars().next(), y.chars().next()) else {
            // One name ran out: shorter first. The last step only keeps the
            // order stable for names that differ in case or leading zeros.
            return x.len().cmp(&y.len()).then_with(|| a.cmp(b));
        };
        let order = if c.is_ascii_digit() && d.is_ascii_digit() {
            let (m, n) = (take_number(&mut x), take_number(&mut y));
            m.len().cmp(&n.len()).then_with(|| m.cmp(n))
        } else {
            x = &x[c.len_utf8()..];
            y = &y[d.len_utf8()..];
            key(c).cmp(key(d))
        };
        if order.is_ne() {
            return order;
        }
    }
}

/// Removes the leading digits from `text`, returning them without leading zeros.
fn take_number<'a>(text: &mut &'a str) -> &'a str {
    let end = text
        .find(|c: char| !c.is_ascii_digit())
        .unwrap_or(text.len());
    let (digits, rest) = text.split_at(end);
    *text = rest;
    digits.trim_start_matches('0')
}

fn key(c: char) -> impl Iterator<Item = char> {
    let c = if matches!(c, '\\' | '/') { '\0' } else { c };
    c.to_lowercase()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sorted(mut names: Vec<&str>) -> Vec<&str> {
        names.sort_by(|a, b| compare(a, b));
        names
    }

    #[test]
    fn sorts_numbers_by_value_and_ignores_case() {
        let expected = vec![
            "apple.jpg",
            "Banana.jpg",
            "IMG_2.jpg",
            "img_010.jpg",
            "IMG_11.jpg",
        ];
        let mut shuffled = expected.clone();
        shuffled.reverse();
        assert_eq!(sorted(shuffled), expected);
    }

    #[test]
    fn keeps_subfolders_next_to_their_parent() {
        assert_eq!(
            sorted(vec![
                "C:\\Trip 2",
                "C:\\Trip\\Day 10",
                "C:\\Trip\\Day 9",
                "C:\\Trip"
            ]),
            [
                "C:\\Trip",
                "C:\\Trip\\Day 9",
                "C:\\Trip\\Day 10",
                "C:\\Trip 2"
            ]
        );
    }

    #[test]
    fn handles_long_numbers_and_accents() {
        assert!(compare("99999999999999999999998", "99999999999999999999999").is_lt());
        assert!(compare("É1", "é2").is_lt());
        assert!(compare("a", "a").is_eq());
    }
}
