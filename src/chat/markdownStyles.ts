import { italic, medium, mono, radius, semibold, type, type Colors } from '@/src/theme';

// Markdown theme for assistant answers. Ink throughout; links are orange words,
// the one thing in a reply you tap.
export const createMarkdownStyles = (colors: Colors) => {
  const code = { ...mono, color: colors.ink, backgroundColor: colors.well, fontSize: 13.5, lineHeight: 20 };
  const block = { ...code, borderWidth: 0, borderRadius: radius.md, padding: 14, marginBottom: 12 };
  const heading = { ...semibold, color: colors.ink };
  return {
    body: { ...type.body, color: colors.ink },
    paragraph: { marginTop: 0, marginBottom: 10 },
    // The renderer adds weights and slants of its own, which would draw a false
    // bold on top of a face that already is one.
    strong: { ...semibold, fontWeight: 'normal' as const },
    em: { ...italic, fontStyle: 'normal' as const },
    heading1: { ...heading, fontSize: 22, lineHeight: 28, letterSpacing: -0.55, marginTop: 6, marginBottom: 6 },
    heading2: { ...heading, fontSize: 19, lineHeight: 25, letterSpacing: -0.4, marginTop: 6, marginBottom: 6 },
    heading3: { ...heading, fontSize: 17, lineHeight: 23, letterSpacing: -0.3, marginTop: 4, marginBottom: 4 },
    heading4: { ...heading, fontSize: 16, lineHeight: 23, marginTop: 2, marginBottom: 4 },
    heading5: { ...heading, fontSize: 16, lineHeight: 23, marginTop: 2, marginBottom: 4 },
    heading6: { ...heading, fontSize: 16, lineHeight: 23, marginTop: 2, marginBottom: 4 },
    bullet_list: { marginBottom: 10 },
    ordered_list: { marginBottom: 10 },
    list_item: { marginBottom: 4 },
    // One width for every number and dot, so that the words line up.
    ordered_list_icon: { minWidth: 20, marginLeft: 0, marginRight: 8, textAlign: 'right' as const },
    bullet_list_icon: { minWidth: 20, marginLeft: 0, marginRight: 8, textAlign: 'right' as const },
    // No box of its own round inline code: the ground alone marks it.
    code_inline: { ...code, borderWidth: 0, borderRadius: 5, padding: 0, paddingHorizontal: 4, fontSize: 14 },
    code_block: block,
    fence: block,
    blockquote: {
      backgroundColor: 'transparent',
      borderColor: colors.lineStrong,
      borderLeftWidth: 3,
      paddingHorizontal: 12,
      marginLeft: 0,
      marginBottom: 10,
    },
    link: { ...medium, color: colors.deep, textDecorationLine: 'underline' as const },
    hr: { backgroundColor: colors.line, marginVertical: 12 },
    table: { borderColor: colors.line, borderRadius: radius.sm, marginBottom: 10 },
    tr: { borderColor: colors.line },
    th: { ...semibold, padding: 7 },
    td: { padding: 7 },
  };
};
