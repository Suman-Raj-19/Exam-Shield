/* Pre-loaded demo exams spanning Class 1 to CS Students */
window.DEFAULT_EXAMS = [
  {
    id: "exam-junior-1",
    code: "JR101",
    title: "Class 1–3: Fun Maths & World Quiz",
    mode: "junior",
    durationMins: 8,
    maxStrikes: 3,
    shuffleQuestions: true,
    shuffleOptions: true,
    allowAudio: true,
    description: "Kid-friendly big buttons, visual emojis, and Read Aloud voice support with full copy-paste protection.",
    questions: [
      {
        id: "j1",
        type: "mcq",
        marks: 10,
        emoji: "🍎🍎 + 🍎🍎🍎",
        prompt: "If you have 2 apples and get 3 more apples, how many apples do you have?",
        options: ["4 apples", "5 apples", "6 apples", "3 apples"],
        correctIndex: 1
      },
      {
        id: "j2",
        type: "mcq",
        marks: 10,
        emoji: "🦁",
        prompt: "Which animal is known as the King of the Jungle?",
        options: ["Elephant", "Rabbit", "Lion", "Giraffe"],
        correctIndex: 2
      },
      {
        id: "j3",
        type: "mcq",
        marks: 10,
        emoji: "🌈",
        prompt: "How many colors are there in a rainbow?",
        options: ["5 colors", "6 colors", "7 colors", "9 colors"],
        correctIndex: 2
      },
      {
        id: "j4",
        type: "mcq",
        marks: 10,
        emoji: "☀️",
        prompt: "Which star gives Earth light and warmth during the day?",
        options: ["Moon", "Sun", "Mars", "Cloud"],
        correctIndex: 1
      },
      {
        id: "j5",
        type: "mcq",
        marks: 10,
        emoji: "🔟 - 4️⃣",
        prompt: "What is 10 minus 4?",
        options: ["6", "7", "5", "8"],
        correctIndex: 0
      }
    ]
  },
  {
    id: "exam-school-10",
    code: "SC202",
    title: "Class 9–10: Science & Maths Assessment",
    mode: "school",
    durationMins: 12,
    maxStrikes: 3,
    shuffleQuestions: true,
    shuffleOptions: true,
    allowAudio: false,
    description: "Mixed MCQs and typed Short Answer test. Copy-paste and switching tabs are blocked and logged.",
    questions: [
      {
        id: "s1",
        type: "mcq",
        marks: 10,
        prompt: "What is the SI unit of electrical resistance?",
        options: ["Volt", "Ampere", "Ohm", "Watt"],
        correctIndex: 2
      },
      {
        id: "s2",
        type: "mcq",
        marks: 10,
        prompt: "Which organelle is called the powerhouse of the cell?",
        options: ["Ribosome", "Mitochondria", "Nucleus", "Golgi body"],
        correctIndex: 1
      },
      {
        id: "s3",
        type: "mcq",
        marks: 10,
        prompt: "If 3x + 5 = 20, what is the value of x?",
        options: ["3", "4", "5", "6"],
        correctIndex: 2
      },
      {
        id: "s4",
        type: "short",
        marks: 20,
        prompt: "Briefly explain photosynthesis in your own words (paste is blocked — type your answer).",
        keywords: ["sunlight", "chlorophyll", "carbon dioxide", "oxygen", "food", "glucose", "plants"]
      },
      {
        id: "s5",
        type: "mcq",
        marks: 10,
        prompt: "What is the chemical formula of Sulphuric Acid?",
        options: ["HCl", "H2SO4", "HNO3", "NaOH"],
        correctIndex: 1
      }
    ]
  },
  {
    id: "exam-cs-pro",
    code: "CS301",
    title: "CS Student: DSA, OS & Live Coding Exam",
    mode: "cs",
    durationMins: 15,
    maxStrikes: 3,
    shuffleQuestions: false,
    shuffleOptions: true,
    allowAudio: false,
    description: "Mettl-style technical assessment with Computer Science MCQs and a locked live JavaScript coding editor with auto test cases.",
    questions: [
      {
        id: "c1",
        type: "mcq",
        marks: 10,
        prompt: "What is the worst-case time complexity of Binary Search on a sorted array of size n?",
        options: ["O(n)", "O(log n)", "O(n log n)", "O(1)"],
        correctIndex: 1
      },
      {
        id: "c2",
        type: "mcq",
        marks: 10,
        prompt: "Which data structure works on the LIFO (Last In, First Out) principle?",
        options: ["Queue", "Stack", "Linked List", "Min Heap"],
        correctIndex: 1
      },
      {
        id: "c3",
        type: "mcq",
        marks: 10,
        prompt: "Which SQL command is used to remove a table and its entire structure permanently?",
        options: ["DELETE", "REMOVE", "DROP", "CLEAR"],
        correctIndex: 2
      },
      {
        id: "c4",
        type: "code",
        marks: 30,
        prompt: "Write a JavaScript function `solve(nums)` that returns the sum of all EVEN numbers in the array `nums`. (Copy-paste inside the editor is blocked.)",
        fnName: "solve",
        starterCode: `function solve(nums) {\n  // Return the sum of all even numbers in nums\n  \n}`,
        tests: [
          { args: [[1, 2, 3, 4, 5, 6]], expected: 12 },
          { args: [[1, 3, 5]], expected: 0 },
          { args: [[10, -4, 7, 2]], expected: 8 },
          { args: [[]], expected: 0 }
        ]
      },
      {
        id: "c5",
        type: "code",
        marks: 30,
        prompt: "Write a JavaScript function `solve(str)` that returns `true` if `str` is a palindrome (ignoring case), otherwise `false`.",
        fnName: "solve",
        starterCode: `function solve(str) {\n  // Return true if str is a palindrome (case-insensitive)\n  \n}`,
        tests: [
          { args: ["madam"], expected: true },
          { args: ["RaceCar"], expected: true },
          { args: ["examguard"], expected: false },
          { args: ["a"], expected: true }
        ]
      }
    ]
  }
];
