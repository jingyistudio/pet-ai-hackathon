export interface PetProfile {
  name: string;
  breed: string;
  gender: 'male' | 'female' | 'unknown';
  age: string;
  personality: string[];
  specialMarks: string;
  ownerName: string;
  contact: string;
  ownerNote: string;
}

export interface CardTheme {
  id: string;
  name: string;
  primaryColor: string;
  bgColor: string;
  cardBg: string;
  textColor: string;
  accentColor: string;
}

export interface PredefinedExample {
  id: string;
  breed: string;
  name: string;
  gender: 'male' | 'female' | 'unknown';
  age: string;
  personality: string[];
  specialMarks: string;
  imagePath: string;
  themeId: string;
}
