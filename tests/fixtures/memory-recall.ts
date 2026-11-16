/**
 * Ten unrelated tasks run in one folder (as a benchmark does), each with two notes, plus three
 * earlier sessions of different ages. No real user data.
 */
export const TASKS: { key: string; first: string; later: string; notes: [string, string] }[] = [
  {
    key: 'gcode',
    first: 'Convert this G-code file into a readable list of drawing moves.',
    later: 'Some G-code lines start with a semicolon; how should the parser treat them?',
    notes: [
      "G-code lines starting with ';' are comments and must be skipped by the parser.",
      'G1 moves with an E value extrude material; G0 moves only travel.',
    ],
  },
  {
    key: 'tensor',
    first: 'Implement tensor-parallel linear layers for the transformer model.',
    later: 'How should the column-parallel layer split its weight matrix?',
    notes: [
      'Shard the weight matrix by columns for column-parallel linear layers and all-gather outputs.',
      'Row-parallel linear layers need an all-reduce after the matmul.',
    ],
  },
  {
    key: 'kv',
    first: 'Build a gRPC key-value store server with get and set.',
    later: 'Which port should the gRPC key-value server listen on?',
    notes: [
      'The key-value gRPC server must keep running in the background on port 5328.',
      'Regenerate the Python gRPC stubs with grpc_tools.protoc after editing kv.proto.',
    ],
  },
  {
    key: 'eigen',
    first: 'Speed up the largest eigenvalue computation for big symmetric matrices.',
    later: 'Power iteration converges too slowly on these eigenvalue problems; what else works?',
    notes: [
      'Power iteration converges slowly when the top two eigenvalues are close; use Lanczos.',
      'numpy.linalg.eigh is faster than eig for symmetric matrices.',
    ],
  },
  {
    key: 'sqlite',
    first: 'Recover the rows from the truncated SQLite database file.',
    later: 'Can sqlite recover rows from a damaged database file by itself?',
    notes: [
      'A truncated SQLite file still has intact leaf pages; scan pages for record headers.',
      'Use the sqlite3 .recover command to dump what a damaged database still holds.',
    ],
  },
  {
    key: 'chess',
    first: 'Find the best chess move in the position shown in this board image.',
    later: 'What position format does the chess engine expect?',
    notes: [
      'Read the chess board from the image square by square before calling the engine.',
      'Stockfish expects the chess position as FEN with the side to move.',
    ],
  },
  {
    key: 'mips',
    first: 'Write a MIPS interpreter in JavaScript that runs the test program.',
    later: 'Our MIPS branch instructions jump one instruction too early; why?',
    notes: [
      'MIPS branch instructions have a delay slot: the next instruction runs before the jump.',
      'MIPS register $zero always reads as 0, even after writes.',
    ],
  },
  {
    key: 'dna',
    first: 'Design PCR primers to insert the DNA fragment into the plasmid.',
    later: 'How close should the primer melting temperatures be?',
    notes: [
      'PCR primer melting temperatures should be within 5 °C of each other.',
      "Add the restriction site plus 6 extra bases at the 5' end of each primer.",
    ],
  },
  {
    key: 'git',
    first: 'Fix the broken git history and recover the lost commit.',
    later: 'The commit vanished after a git reset; where can I find it?',
    notes: [
      'git reflog shows commits that were lost after a reset.',
      'Use git fsck --lost-found to find dangling commits.',
    ],
  },
  {
    key: 'async',
    first: 'Cancel the pending asyncio tasks cleanly when the service shuts down.',
    later: 'How do I await cancelled asyncio tasks without errors?',
    notes: [
      'Cancel asyncio tasks, then await them with gather(return_exceptions=True).',
      'Signal handlers must use loop.call_soon_threadsafe to stop the asyncio loop.',
    ],
  },
];
/** Earlier sessions in the same folder: the newest is a day old, the oldest is 40 days old. */
export const SESSIONS: {
  key: string;
  task: string;
  daysAgo: number;
  goal: string;
  next: string;
}[] = [
  {
    key: 'recent',
    task: 'kv',
    daysAgo: 1,
    goal: 'Build the gRPC key-value store server',
    next: 'Start the key-value server in the background and run the client tests.',
  },
  {
    key: 'week',
    task: 'eigen',
    daysAgo: 8,
    goal: 'Speed up the eigenvalue computation',
    next: 'Benchmark Lanczos against power iteration on the eigenvalue tests.',
  },
  {
    key: 'old',
    task: 'git',
    daysAgo: 40,
    goal: 'Recover the lost commit from the git history',
    next: 'Merge PR #10 after the review.',
  },
];
/** Prompts that need nothing from this folder's notes. */
export const OFF_TOPIC = [
  'thanks, that worked',
  'write a haiku about autumn leaves',
  'what time zone is Tokyo in?',
  'rename the variable foo to bar in utils.py',
];
