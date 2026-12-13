import type { GradeMeta } from '../types/math';

export const ADMIN_EMAIL = 'kidscenter244@gmail.com';

export const ACADEMIC_YEARS = ['2025/2026', '2026/2027', '2024/2025'];

export const SUBJECT_OPTIONS = [
  { id: 'Mathematics', labelAr: 'الرياضيات (Mathematics)', labelEn: 'Mathematics' },
];

export const GRADES_CATALOG: GradeMeta[] = [
  {
    id: 'p1',
    stage: 'primary',
    order: 1,
    titleAr: 'الصف الأول الابتدائي',
    titleEn: 'Grade 1 Primary',
    shortLabel: 'أولى ابتدائي',
  },
  {
    id: 'p2',
    stage: 'primary',
    order: 2,
    titleAr: 'الصف الثاني الابتدائي',
    titleEn: 'Grade 2 Primary',
    shortLabel: 'تانية ابتدائي',
  },
  {
    id: 'p3',
    stage: 'primary',
    order: 3,
    titleAr: 'الصف الثالث الابتدائي',
    titleEn: 'Grade 3 Primary',
    shortLabel: 'تالتة ابتدائي',
  },
  {
    id: 'p4',
    stage: 'primary',
    order: 4,
    titleAr: 'الصف الرابع الابتدائي',
    titleEn: 'Grade 4 Primary',
    shortLabel: 'رابعة ابتدائي',
  },
  {
    id: 'p5',
    stage: 'primary',
    order: 5,
    titleAr: 'الصف الخامس الابتدائي',
    titleEn: 'Grade 5 Primary',
    shortLabel: 'خامسة ابتدائي',
  },
  {
    id: 'p6',
    stage: 'primary',
    order: 6,
    titleAr: 'الصف السادس الابتدائي',
    titleEn: 'Grade 6 Primary',
    shortLabel: 'سادسة ابتدائي',
  },
  {
    id: 'prep1',
    stage: 'preparatory',
    order: 7,
    titleAr: 'الصف الأول الإعدادي',
    titleEn: 'Grade 1 Preparatory',
    shortLabel: 'أولى إعدادي',
  },
  {
    id: 'prep2',
    stage: 'preparatory',
    order: 8,
    titleAr: 'الصف الثاني الإعدادي',
    titleEn: 'Grade 2 Preparatory',
    shortLabel: 'تانية إعدادي',
  },
];
