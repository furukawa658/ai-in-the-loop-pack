use crate::models::GlossaryEntry;

fn substitution_cost(left: char, right: char) -> f32 {
    if left == right {
        return 0.0;
    }
    if left.eq_ignore_ascii_case(&right) {
        return 0.2;
    }

    let pair = if left < right { (left, right) } else { (right, left) };
    match pair {
        ('0', 'O') | ('0', 'o') | ('0', 'Q') => 0.15,
        ('1', 'I') | ('1', 'l') | ('I', 'l') => 0.15,
        ('2', 'Z') | ('2', 'z') => 0.2,
        ('5', 'S') | ('5', 's') => 0.2,
        ('8', 'B') | ('8', 'b') => 0.2,
        ('-', '_') | ('-', 'ー') => 0.15,
        ('ロ', '口') | ('二', 'ニ') | ('カ', '力') | ('タ', '夕') => 0.15,
        ('エ', '工') | ('ト', '卜') | ('チ', '千') | ('ハ', '八') => 0.15,
        ('シ', 'ツ') | ('ソ', 'ン') | ('ノ', 'メ') | ('ク', 'ケ') => 0.2,
        ('埋', '理') | ('承', '蒸') | ('待', '持') | ('微', '徴') => 0.25,
        ('カ', 'ガ') | ('サ', 'ザ') | ('タ', 'ダ') | ('ハ', 'バ') | ('ハ', 'パ') => 0.2,
        _ => 1.0,
    }
}

pub fn visual_levenshtein(left: &str, right: &str) -> f32 {
    let left_chars: Vec<char> = left.chars().collect();
    let right_chars: Vec<char> = right.chars().collect();
    if left_chars.is_empty() {
        return right_chars.len() as f32;
    }
    if right_chars.is_empty() {
        return left_chars.len() as f32;
    }

    let mut previous: Vec<f32> = (0..=right_chars.len()).map(|index| index as f32).collect();
    let mut current = vec![0.0; right_chars.len() + 1];

    for (left_index, left_char) in left_chars.iter().enumerate() {
        current[0] = (left_index + 1) as f32;
        for (right_index, right_char) in right_chars.iter().enumerate() {
            let deletion = previous[right_index + 1] + 1.0;
            let insertion = current[right_index] + 1.0;
            let substitution = previous[right_index] + substitution_cost(*left_char, *right_char);
            current[right_index + 1] = deletion.min(insertion).min(substitution);
        }
        std::mem::swap(&mut previous, &mut current);
    }

    previous[right_chars.len()]
}

pub fn find_best_glossary_match<'a>(
    token: &str,
    entries: &'a [GlossaryEntry],
) -> Option<(&'a GlossaryEntry, f32)> {
    let token_length = token.chars().count();
    if token_length < 3 || entries.iter().any(|entry| entry.term == token) {
        return None;
    }

    let maximum_distance = (token_length as f32 * 0.15).clamp(0.35, 1.5);
    let mut candidates: Vec<(&GlossaryEntry, f32)> = entries
        .iter()
        .filter(|entry| entry.term.chars().count().abs_diff(token_length) <= 2)
        .filter_map(|entry| {
            let distance = visual_levenshtein(token, &entry.term);
            (distance > 0.0 && distance <= maximum_distance).then_some((entry, distance))
        })
        .collect();
    candidates.sort_by(|left, right| left.1.partial_cmp(&right.1).unwrap_or(std::cmp::Ordering::Equal));

    match candidates.as_slice() {
        [] => None,
        [only] => Some(*only),
        [best, next, ..] if next.1 - best.1 >= 0.25 => Some(*best),
        _ => None,
    }
}
