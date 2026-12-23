// The bundled MathJax has every TeX package, and several of them put free CSS or an address on the
// output (`\bbox[background:url(…)]`, `\mmlToken{mglyph}[src=…]`, `\unicode[…]`, a colour value
// with a `;` in it), which the browser loads the moment the maths is shown. Forbidding the known
// ones keeps missing others, so maths in an answer is typeset only when every command in it is on
// this list of plain layout commands; anything else is shown as the text the model wrote.

const COMMANDS = new Set(
  (
    // Greek and Hebrew letters
    'alpha beta gamma delta epsilon varepsilon zeta eta theta vartheta iota kappa varkappa lambda mu nu xi omicron pi varpi ' +
    'rho varrho sigma varsigma tau upsilon phi varphi chi psi omega digamma Gamma Delta Theta Lambda Xi Pi Sigma Upsilon Phi ' +
    'Psi Omega varGamma varDelta varTheta varLambda varXi varPi varSigma varUpsilon varPhi varPsi varOmega aleph beth gimel daleth ' +
    // Binary operators
    'pm mp times div cdot ast star circ bullet oplus ominus otimes oslash odot cap cup sqcap sqcup vee wedge lor land setminus ' +
    'smallsetminus wr diamond bigtriangleup bigtriangledown triangleleft triangleright lhd rhd unlhd unrhd amalg dagger ddagger ' +
    'uplus barwedge veebar boxplus boxminus boxtimes boxdot ltimes rtimes curlywedge curlyvee dotplus intercal divideontimes ' +
    'centerdot bmod pmod pod mod ' +
    // Relations
    'le leq ge geq ne neq equiv approx approxeq sim simeq cong propto prec succ preceq succeq ll gg lll ggg subset supset ' +
    'subseteq supseteq subsetneq supsetneq sqsubset sqsupset sqsubseteq sqsupseteq in ni notin owns mid nmid parallel ' +
    'nparallel perp vdash dashv models asymp doteq bowtie smile frown lessgtr gtrless leqslant geqslant lesssim gtrsim nless ' +
    'ngtr nleq ngeq lneq gneq lneqq gneqq leqq geqq coloneqq eqqcolon triangleq therefore because lt gt not colon ' +
    // Arrows
    'to gets leftarrow rightarrow leftrightarrow Leftarrow Rightarrow Leftrightarrow longleftarrow longrightarrow ' +
    'longleftrightarrow Longleftarrow Longrightarrow Longleftrightarrow iff implies impliedby mapsto longmapsto uparrow ' +
    'downarrow updownarrow Uparrow Downarrow Updownarrow nearrow searrow swarrow nwarrow hookleftarrow hookrightarrow ' +
    'leftharpoonup leftharpoondown rightharpoonup rightharpoondown rightleftharpoons leftrightharpoons rightleftarrows ' +
    'leftrightarrows nrightarrow nleftarrow nRightarrow nLeftarrow nleftrightarrow nLeftrightarrow circlearrowleft ' +
    'circlearrowright curvearrowleft curvearrowright twoheadrightarrow twoheadleftarrow rightsquigarrow leadsto xrightarrow ' +
    'xleftarrow ' +
    // Big operators and named functions
    'sum prod coprod int iint iiint oint bigcup bigcap bigsqcup bigvee bigwedge bigoplus bigotimes bigodot biguplus lim ' +
    'limsup liminf sup inf max min arg det dim exp gcd hom ker lg ln log Pr deg sin cos tan cot sec csc arcsin arccos ' +
    'arctan sinh cosh tanh coth operatorname limits nolimits displaystyle textstyle scriptstyle scriptscriptstyle mathop ' +
    'mathbin mathrel mathord mathopen mathclose mathpunct mathinner ' +
    // Other symbols
    'infty partial nabla forall exists nexists emptyset varnothing neg lnot top bot angle measuredangle triangle square ' +
    'blacksquare Box Diamond hbar hslash ell wp Re Im prime backprime dots ldots cdots vdots ddots dotsb dotsc dotsm dotsi ' +
    'dotso ldotp cdotp surd flat natural sharp clubsuit diamondsuit heartsuit spadesuit checkmark imath jmath complement ' +
    'dag ddag mho eth blacktriangle triangledown blacktriangledown lozenge blacklozenge bigstar diagup diagdown And ' +
    // Delimiters and their sizes
    'left right middle big Big bigg Bigg bigl bigr Bigl Bigr biggl biggr Biggl Biggr langle rangle lceil rceil lfloor ' +
    'rfloor lvert rvert lVert rVert vert Vert backslash lbrace rbrace lbrack rbrack ulcorner urcorner llcorner lrcorner ' +
    'lgroup rgroup ' +
    // Fractions, roots, stacking
    'frac dfrac tfrac cfrac binom dbinom tbinom choose over atop sqrt root of substack overset underset stackrel ' +
    // Accents and braces
    'hat widehat tilde widetilde bar overline underline vec overrightarrow overleftarrow overleftrightarrow ' +
    'underrightarrow underleftarrow underleftrightarrow dot ddot dddot acute grave breve check mathring overbrace ' +
    'underbrace boxed ' +
    // Fonts and text
    'mathrm mathbf mathit mathsf mathtt mathcal mathscr mathfrak mathbb mathnormal boldsymbol bm pmb rm bf it sf tt cal ' +
    'Bbb text textrm textbf textit textsf texttt textup textnormal emph mbox ' +
    // Spacing, phantoms, alignment
    'quad qquad enspace thinspace medspace thickspace negthinspace negmedspace negthickspace phantom vphantom hphantom ' +
    'smash mathstrut strut cr hline hdashline tag notag nonumber begin end'
  ).split(' '),
);

/** Control symbols: spacing, line breaks and escaped special characters. */
const SYMBOLS = new Set([' ', '\t', '\n', '\r', '\\', ',', ';', ':', '!', '>', '{', '}', '|', '#', '$', '%', '&', '_']);

const ENVIRONMENTS = new Set(
  (
    'matrix pmatrix bmatrix Bmatrix vmatrix Vmatrix smallmatrix cases dcases rcases aligned alignedat gathered split ' +
    'array subarray align align* gather gather* equation equation* multline multline* alignat alignat*'
  ).split(' '),
);

/** A control sequence the way MathJax reads one: `\` and ASCII letters, or `\` and one character. */
const CONTROL_SEQUENCE = /\\([a-zA-Z]+|[\s\S])/gu;

/** True when MathJax can typeset `source` (the text of one `.math` element) without risk. */
export function isSafeMath(source: string): boolean {
  for (const match of source.matchAll(CONTROL_SEQUENCE)) {
    const name = match[1] ?? '';
    if (!/^[a-zA-Z]+$/.test(name)) {
      if (!SYMBOLS.has(name)) return false;
      continue;
    }
    if (!COMMANDS.has(name)) return false;
    if (name === 'begin' || name === 'end') {
      const environment = /^\s*\{([^{}]*)\}/.exec(source.slice((match.index ?? 0) + match[0].length));
      if (!environment || !ENVIRONMENTS.has((environment[1] ?? '').trim())) return false;
    }
  }
  return true;
}
